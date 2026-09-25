import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    const instanceId = Deno.env.get("GREEN_API_INSTANCE_ID");
    const apiToken = Deno.env.get("GREEN_API_TOKEN");

    if (!instanceId || !apiToken) {
      return new Response(
        JSON.stringify({ error: "Green API credentials not configured" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const { message, target, userIds, linkUrl, imageUrl, adminUserId } = await req.json();

    // Verify the caller is an admin via adminUserId database lookup
    if (!adminUserId) {
      return new Response(
        JSON.stringify({ error: "Forbidden" }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const { data: adminUser } = await supabase.from("users").select("user_type").eq("id", adminUserId).single();
    if (adminUser?.user_type !== "admin") {
      return new Response(
        JSON.stringify({ error: "Forbidden" }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (!message || !target) {
      return new Response(
        JSON.stringify({ error: "message and target are required" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Fetch users based on target
    // Supabase caps each request at 1000 rows, so page through all users
    const PAGE_SIZE = 1000;
    const fetchAllUsers = async (
      columns: string,
      applyFilters: (q: any) => any
    ): Promise<any[]> => {
      const all: any[] = [];
      let offset = 0;
      while (true) {
        const { data, error: usersError } = await applyFilters(
          supabase.from("users").select(columns).order("id")
        ).range(offset, offset + PAGE_SIZE - 1);
        if (usersError) throw new Error(`Failed to fetch users: ${usersError.message}`);
        all.push(...(data ?? []));
        if ((data ?? []).length < PAGE_SIZE) break;
        offset += PAGE_SIZE;
      }
      return all;
    };

    let users;
    if (target === "selected" && Array.isArray(userIds) && userIds.length > 0) {
      users = await fetchAllUsers(
        "id, name, username, whatsapp_number, expiration_date",
        (q) => q.in("id", userIds)
      );
    } else {
      users = await fetchAllUsers(
        "id, name, username, whatsapp_number, expiration_date",
        (q) => {
          let query = q.neq("user_type", "admin");
          if (target === "expired") {
            query = query.lt("expiration_date", new Date().toISOString());
          } else if (target === "active") {
            query = query.gte("expiration_date", new Date().toISOString());
          }
          return query;
        }
      );
    }

    const usersWithPhone = (users || []).filter(
      (u) => u.whatsapp_number && u.whatsapp_number.trim() !== ""
    );

    let sent = 0;
    let failed = 0;
    const errors: string[] = [];
    // Per-recipient outcome so the admin UI can track who received the message
    const results: { userId: string; status: "sent" | "failed"; error?: string }[] = [];

    for (const user of usersWithPhone) {
      let phone = user.whatsapp_number.replace(/\D/g, "");
      // Normalize SA numbers: 0xx -> 27xx
      if (phone.startsWith("0")) {
        phone = "27" + phone.slice(1);
      }

      // Personalize message
      const personalizedMessage = message
        .replace(/\{name\}/gi, user.name || "Customer")
        .replace(/\{email\}/gi, user.username || "");

      // Append link URL to message if provided
      const fullMessage = linkUrl
        ? `${personalizedMessage}\n\n${linkUrl}`
        : personalizedMessage;

      try {
        let waResponse;

        if (imageUrl) {
          // Send image with caption using sendFileByUrl
          const fileName = imageUrl.split("/").pop()?.split("?")[0] || "image.jpg";
          waResponse = await fetch(
            `https://api.green-api.com/waInstance${instanceId}/sendFileByUrl/${apiToken}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                chatId: `${phone}@c.us`,
                urlFile: imageUrl,
                fileName,
                caption: fullMessage,
              }),
            }
          );
        } else {
          waResponse = await fetch(
            `https://api.green-api.com/waInstance${instanceId}/sendMessage/${apiToken}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                chatId: `${phone}@c.us`,
                message: fullMessage,
                linkPreview: !!linkUrl,
              }),
            }
          );
        }

        const waResult = await waResponse.json();
        if (waResult.idMessage) {
          sent++;
          results.push({ userId: user.id, status: "sent" });
        } else {
          failed++;
          errors.push(`${user.name || user.username}: ${JSON.stringify(waResult)}`);
          results.push({ userId: user.id, status: "failed", error: JSON.stringify(waResult) });
        }
      } catch (err) {
        failed++;
        errors.push(`${user.name || user.username}: ${err.message}`);
        results.push({ userId: user.id, status: "failed", error: err.message });
      }

      // Small delay to avoid rate limiting
      await new Promise((r) => setTimeout(r, 500));
    }

    return new Response(
      JSON.stringify({
        version: 2,
        total: usersWithPhone.length,
        sent,
        failed,
        skippedNoPhone: (users || []).length - usersWithPhone.length,
        errors: errors.slice(0, 10),
        results,
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    console.error("Bulk WhatsApp error:", err);
    return new Response(
      JSON.stringify({ error: err.message }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});

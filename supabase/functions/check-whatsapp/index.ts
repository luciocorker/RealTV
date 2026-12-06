import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let body: { phone?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "A valid JSON body is required" }, 400);
  }

  if (typeof body.phone !== "string" || !body.phone.trim()) {
    return json({ error: "phone is required" }, 400);
  }

  let phone = body.phone.replace(/\D/g, "");
  if (phone.startsWith("00")) phone = phone.slice(2);
  if (phone.startsWith("0")) phone = `27${phone.slice(1)}`;
  if (phone.length < 8 || phone.length > 15) {
    return json({ error: "Enter a valid phone number in international format" }, 400);
  }

  const loginKey = Deno.env.get("REAWAP_LOGIN_KEY");
  if (!loginKey) {
    console.error("REAWAP_LOGIN_KEY is not configured");
    return json({ error: "WhatsApp verification is not configured" }, 500);
  }

  try {
    const response = await fetch("https://reawap.com/api/v1/contacts/check", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${loginKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ phone: `+${phone}` }),
    });

    const result = await response.json();
    if (!response.ok) {
      console.error("Reawap contact check failed:", response.status);
      return json({ error: "WhatsApp number could not be verified" }, 502);
    }
    if (typeof result.onWhatsApp !== "boolean") {
      console.error("Reawap contact check returned an unexpected response");
      return json({ error: "WhatsApp number could not be verified" }, 502);
    }

    return json({ exists: result.onWhatsApp });
  } catch (error) {
    console.error("Reawap contact check request failed:", error);
    return json({ error: "WhatsApp number could not be verified" }, 502);
  }
});

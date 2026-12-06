import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers });

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const body = await req.json();
    const adminUserId = String(body.adminUserId ?? "");
    const action = String(body.action ?? "");
    if (!adminUserId) return json({ error: "Forbidden" }, 403);

    const { data: admin, error: adminError } = await supabase
      .from("users")
      .select("id, user_type")
      .eq("id", adminUserId)
      .maybeSingle();
    if (adminError || admin?.user_type !== "admin") return json({ error: "Forbidden" }, 403);

    if (action === "list") {
      const { data, error } = await supabase
        .from("eft_payment_proofs")
        .select("id, reawap_message_id, customer_whatsapp, message_text, storage_path, content_type, order_id, extracted_order_number, extracted_amount, ai_confidence, ai_summary, auto_credit_error, check_status, check_notes, status, created_at, eft_orders(order_number, customer_name, customer_email, product_name, amount, currency, plan_id, subscription_days, status)")
        .eq("status", "needs_review")
        .order("created_at", { ascending: true })
        .limit(100);
      if (error) throw error;
      const proofs = await Promise.all((data ?? []).map(async (proof: Record<string, unknown>) => {
        const path = proof.storage_path;
        if (typeof path !== "string" || !path) return proof;
        const { data: signed } = await supabase.storage
          .from("eft-payment-proofs")
          .createSignedUrl(path, 300);
        return { ...proof, proofUrl: signed?.signedUrl ?? null };
      }));
      return json({ proofs });
    }

    const proofId = String(body.proofId ?? "");
    if (!proofId) return json({ error: "proofId is required" }, 400);

    const { data: proof, error: proofError } = await supabase
      .from("eft_payment_proofs")
      .select("id, order_id, status, check_status, customer_whatsapp, eft_orders(id, user_id, customer_email, plan_id, status)")
      .eq("id", proofId)
      .maybeSingle();
    if (proofError || !proof) return json({ error: "Proof not found" }, 404);
    if (proof.status !== "needs_review") return json({ error: "This proof has already been reviewed" }, 409);

    const order = Array.isArray(proof.eft_orders) ? proof.eft_orders[0] : proof.eft_orders;
    if (action === "link") {
      const orderNumber = String(body.orderNumber ?? "").trim();
      if (!orderNumber) return json({ error: "orderNumber is required" }, 400);
      const { data: orderToLink, error: orderLookupError } = await supabase
        .from("eft_orders")
        .select("id, order_number, customer_whatsapp, status")
        .eq("order_number", orderNumber)
        .maybeSingle();
      if (orderLookupError || !orderToLink) return json({ error: "Order not found" }, 404);
      const normalizePhone = (value: string) => {
        let digits = value.replace(/\D/g, "");
        if (digits.startsWith("00")) digits = digits.slice(2);
        if (digits.startsWith("0")) digits = `27${digits.slice(1)}`;
        return digits;
      };
      if (normalizePhone(proof.customer_whatsapp) !== normalizePhone(orderToLink.customer_whatsapp)) {
        return json({ error: "The order and proof came from different WhatsApp numbers" }, 400);
      }
      if (!["awaiting_payment", "proof_received", "needs_review"].includes(orderToLink.status)) {
        return json({ error: "Order is not available for proof review" }, 409);
      }
      const { error: updateError } = await supabase.from("eft_payment_proofs").update({
        order_id: orderToLink.id,
        check_notes: "Manually linked by admin. Review the proof fields before approving.",
      }).eq("id", proofId).eq("status", "needs_review");
      if (updateError) throw updateError;
      await supabase.from("eft_orders").update({ status: "needs_review", updated_at: new Date().toISOString() })
        .eq("id", orderToLink.id).in("status", ["awaiting_payment", "proof_received"]);
      return json({ success: true, status: "linked" });
    }
    if (!order?.id) return json({ error: "This proof is not linked to an order" }, 400);

    if (action === "reject") {
      const reason = String(body.reason ?? "Rejected by admin").slice(0, 500);
      if (order?.id) {
        const { data: rejectedOrder, error: rejectOrderError } = await supabase.from("eft_orders")
          .update({ status: "rejected", rejection_reason: reason, updated_at: new Date().toISOString() })
          .eq("id", order.id).eq("status", "needs_review").select("id").maybeSingle();
        if (rejectOrderError) throw rejectOrderError;
        if (!rejectedOrder) return json({ error: "Order is already being processed or is no longer reviewable" }, 409);
      }
      const { error } = await supabase.from("eft_payment_proofs").update({
        status: "rejected",
        reviewed_by: adminUserId,
        reviewed_at: new Date().toISOString(),
        check_notes: reason,
      }).eq("id", proofId).eq("status", "needs_review");
      if (error) throw error;
      return json({ success: true, status: "rejected" });
    }

    if (action !== "approve") return json({ error: "Unknown action" }, 400);
    if (!order.customer_email || !order.plan_id) {
      return json({ error: "Order is missing the account email or subscription plan" }, 400);
    }

    // Claim atomically so two admin clicks cannot extend the account twice.
    const { data: claimed, error: claimError } = await supabase
      .from("eft_orders")
      .update({ status: "approval_processing", updated_at: new Date().toISOString() })
      .eq("id", order.id)
      .eq("status", "needs_review")
      .select("id")
      .maybeSingle();
    if (claimError) throw claimError;
    if (!claimed) return json({ error: "Order is already being processed or is no longer reviewable" }, 409);

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const extendResponse = await fetch(`${supabaseUrl}/functions/v1/extend-line`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${serviceKey}`,
        "apikey": serviceKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ userEmail: order.customer_email, planId: order.plan_id }),
    });
    const extendText = await extendResponse.text();
    let extendResult: Record<string, unknown> = {};
    try { extendResult = extendText ? JSON.parse(extendText) : {}; } catch { extendResult = { body: extendText }; }
    if (!extendResponse.ok || extendResult.success !== true) {
      await supabase.from("eft_orders").update({ status: "needs_review", updated_at: new Date().toISOString() }).eq("id", order.id).eq("status", "approval_processing");
      return json({ error: "Subscription extension failed; the order remains in review", details: extendResult }, 502);
    }

    const now = new Date().toISOString();
    const { data: finalizedOrder, error: orderUpdateError } = await supabase.from("eft_orders").update({
      status: "approved",
      approved_by: adminUserId,
      approved_at: now,
      approval_method: "admin",
      updated_at: now,
    }).eq("id", order.id).eq("status", "approval_processing").select("id").maybeSingle();
    if (orderUpdateError) {
      console.error("Account extended but could not finalize EFT order:", order.id, orderUpdateError.message);
      return json({ error: "Account extension completed but order finalization failed; contact support before retrying" }, 500);
    }
    if (!finalizedOrder) return json({ error: "Account extension completed but order state changed; contact support before retrying" }, 500);

    const { error: proofUpdateError } = await supabase.from("eft_payment_proofs").update({
      status: "approved",
      reviewed_by: adminUserId,
      reviewed_at: now,
    }).eq("id", proofId).eq("status", "needs_review");
    if (proofUpdateError) console.error("Could not mark approved proof:", proofUpdateError.message);

    const { data: orderDetails } = await supabase
      .from("eft_orders")
      .select("order_number, customer_whatsapp")
      .eq("id", order.id)
      .maybeSingle();
    const reawapKey = Deno.env.get("REAWAP_API_KEY");
    if (reawapKey && orderDetails?.customer_whatsapp) {
      try {
        const phone = orderDetails.customer_whatsapp.replace(/\D/g, "");
        const phoneInternational = phone.startsWith("0") ? `27${phone.slice(1)}` : phone;
        await fetch("https://reawap.com/api/v1/messages", {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${reawapKey}`,
            "Content-Type": "application/json",
            "Idempotency-Key": `eft-approved-${order.id}`,
          },
          body: JSON.stringify({
            to: `+${phoneInternational}`,
            text: `Payment for order ${orderDetails.order_number} has been approved and your subscription has been extended.`,
          }),
        });
      } catch (notifyError) {
        console.error("Approved EFT notification failed:", notifyError);
      }
    }

    return json({ success: true, status: "approved", newExpirationDate: extendResult.newExpirationDate });
  } catch (error) {
    console.error("EFT admin error:", error);
    return json({ error: "EFT admin action failed" }, 500);
  }
});

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const jsonHeaders = { "Content-Type": "application/json" };

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

async function verifySignature(rawBody: string, signatureHeader: string, secret: string) {
  const values = Object.fromEntries(
    signatureHeader.split(",").map((part) => {
      const separator = part.indexOf("=");
      return separator < 0 ? ["", ""] : [part.slice(0, separator).trim(), part.slice(separator + 1).trim()];
    }),
  );
  const timestamp = Number(values.t);
  const suppliedSignature = values.v1 ?? "";
  if (!Number.isFinite(timestamp) || !suppliedSignature) return false;
  if (Math.abs(Date.now() / 1000 - timestamp) >= 300) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${rawBody}`),
  );
  const expectedSignature = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return constantTimeEqual(expectedSignature, suppliedSignature);
}

serve(async (req) => {
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: jsonHeaders,
    });
  }

  try {
    const webhookSecret = Deno.env.get("REAWAP_WEBHOOK_SECRET");
    if (!webhookSecret) {
      console.error("REAWAP_WEBHOOK_SECRET is not configured");
      return new Response(JSON.stringify({ error: "Webhook is not configured" }), {
        status: 500,
        headers: jsonHeaders,
      });
    }

    const rawBody = await req.text();
    const signature = req.headers.get("Reawap-Signature") ?? "";
    if (!(await verifySignature(rawBody, signature, webhookSecret))) {
      return new Response(JSON.stringify({ error: "Invalid or expired signature" }), {
        status: 401,
        headers: jsonHeaders,
      });
    }

    const event = JSON.parse(rawBody);
    if (typeof event?.id !== "string" || typeof event?.type !== "string") {
      return new Response(JSON.stringify({ error: "Invalid event envelope" }), {
        status: 400,
        headers: jsonHeaders,
      });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const isInboundMessage = event.type === "message.received" && event.data?.direction === "inbound";
    const storedPayload = isInboundMessage
      ? {
        id: event.id,
        type: event.type,
        createdAt: event.createdAt,
        numberId: event.numberId,
        data: {
          id: event.data.id,
          direction: event.data.direction,
          from: event.data.from,
          text: typeof event.data.text === "string" ? event.data.text.slice(0, 3000) : null,
          type: event.data.type,
          hasMedia: !!event.data.media,
          createdAt: event.data.createdAt,
          contact: { phone: event.data.contact?.phone },
        },
      }
      : { id: event.id, type: event.type };
    const { error } = await supabase.from("reawap_webhook_events").insert({
      event_id: event.id,
      event_type: event.type,
      // Retain only message fields the inbox worker needs; media itself is fetched from Reawap.
      payload: storedPayload,
      status: isInboundMessage ? "pending" : "ignored",
      processed_at: isInboundMessage ? null : new Date().toISOString(),
    });

    // Reawap retries deliveries. A duplicate event is already safely recorded.
    if (error?.code === "23505") {
      return new Response(JSON.stringify({ received: true, duplicate: true }), {
        status: 200,
        headers: jsonHeaders,
      });
    }
    if (error) {
      console.error("Could not persist Reawap event:", error.message);
      return new Response(JSON.stringify({ error: "Could not persist event" }), {
        status: 500,
        headers: jsonHeaders,
      });
    }

    // Start processing immediately after persistence; Cron remains the recovery path.
    // waitUntil lets Reawap receive its webhook acknowledgement without waiting for Gemini.
    if (isInboundMessage) {
      const processorSecret = Deno.env.get("INBOX_PROCESSOR_SECRET");
      const supabaseUrl = Deno.env.get("SUPABASE_URL");
      if (processorSecret && supabaseUrl) {
        EdgeRuntime.waitUntil((async () => {
          try {
            const response = await fetch(`${supabaseUrl}/functions/v1/process-reawap-inbox`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "x-inbox-secret": processorSecret,
              },
              body: "{}",
            });
            if (!response.ok) {
              console.error("Immediate inbox processing request failed:", response.status, (await response.text()).slice(0, 200));
            }
          } catch (error) {
            console.error("Could not start immediate inbox processing:", error);
          }
        })());
      } else {
        console.error("INBOX_PROCESSOR_SECRET or SUPABASE_URL is not configured; Cron will process the event later");
      }
    }

    return new Response(JSON.stringify({ received: true }), { status: 200, headers: jsonHeaders });
  } catch (error) {
    console.error("Reawap webhook error:", error);
    return new Response(JSON.stringify({ error: "Invalid webhook request" }), {
      status: 400,
      headers: jsonHeaders,
    });
  }
});

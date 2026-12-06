import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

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

const normalizePhone = (value: string) => {
  let phone = value.replace(/\D/g, "");
  if (phone.startsWith("00")) phone = phone.slice(2);
  if (phone.startsWith("0")) phone = `27${phone.slice(1)}`;
  return phone;
};

const hashOtp = async (email: string, phone: string, code: string, secret: string) => {
  const data = new TextEncoder().encode(`${secret}:${email}:${phone}:${code}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

const createOtp = () => {
  const random = new Uint32Array(1);
  crypto.getRandomValues(random);
  return String(random[0] % 1_000_000).padStart(6, "0");
};

const isEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "A valid JSON body is required" }, 400);
  }
  const action = body.action;
  if (action !== "send_otp" && action !== "register") {
    return json({ error: "Unknown action" }, 400);
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const rawPhone = typeof body.phone === "string" ? body.phone.trim() : "";
  const phone = normalizePhone(rawPhone);
  if (!isEmail(email)) return json({ error: "Enter a valid email address" }, 400);
  if (phone.length < 8 || phone.length > 15) return json({ error: "Enter a valid WhatsApp number" }, 400);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const reawapLoginKey = Deno.env.get("REAWAP_LOGIN_KEY");
  if (!supabaseUrl || !serviceKey || !reawapLoginKey) {
    console.error("Signup service configuration is incomplete");
    return json({ error: "Account verification is temporarily unavailable" }, 500);
  }

  try {
    const supabase = createClient(supabaseUrl, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const phoneVariants = [phone, `+${phone}`];
    if (phone.startsWith("27")) phoneVariants.push(`0${phone.slice(2)}`);
    const { data: existingPhone, error: phoneLookupError } = await supabase
      .from("users")
      .select("id")
      .in("whatsapp_number", phoneVariants)
      .limit(1)
      .maybeSingle();
    if (phoneLookupError) throw new Error(`Could not check the WhatsApp number: ${phoneLookupError.message}`);
    if (existingPhone) return json({ error: "This WhatsApp number is already registered to an account." }, 409);

    if (action === "send_otp") {
      const code = createOtp();
      const codeHash = await hashOtp(email, phone, code, serviceKey);
      const { data: claimed, error: claimError } = await supabase.rpc("claim_signup_whatsapp_otp", {
        p_phone: phone,
        p_email: email,
        p_otp_hash: codeHash,
        p_expires_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
      });
      if (claimError) throw new Error(`Could not start WhatsApp verification: ${claimError.message}`);
      if (!claimed) return json({ error: "Please wait one minute before requesting another code." }, 429);

      const checkResponse = await fetch("https://reawap.com/api/v1/contacts/check", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${reawapLoginKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ phone: `+${phone}` }),
        signal: AbortSignal.timeout(10_000),
      });
      const checkResult = await checkResponse.json();
      if (!checkResponse.ok || typeof checkResult.onWhatsApp !== "boolean") {
        console.error("Reawap WhatsApp check failed:", checkResponse.status);
        return json({ error: "Could not verify this WhatsApp number. Please try again." }, 502);
      }
      if (!checkResult.onWhatsApp) {
        return json({ error: "This number is not registered on WhatsApp." }, 400);
      }

      const messageResponse = await fetch("https://reawap.com/api/v1/messages", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${reawapLoginKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": `realtv-signup-${codeHash.slice(0, 40)}`,
        },
        body: JSON.stringify({
          to: `+${phone}`,
          text: `Your RealTV signup verification code is ${code}. It expires in 5 minutes. Do not share this code with anyone.`,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (messageResponse.status !== 202) {
        console.error("Reawap signup OTP send failed:", messageResponse.status);
        return json({ error: "Could not send the WhatsApp code. Please try again later." }, 502);
      }
      return json({ success: true });
    }

    const name = typeof body.name === "string" ? body.name.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const code = typeof body.code === "string" ? body.code.trim() : "";
    if (!name) return json({ error: "Full name is required" }, 400);
    if (password.length < 8 || password.length > 128) {
      return json({ error: "Password must be between 8 and 128 characters" }, 400);
    }
    if (!/^\d{6}$/.test(code)) return json({ error: "Enter the 6-digit WhatsApp code" }, 400);

    const codeHash = await hashOtp(email, phone, code, serviceKey);
    const { data: verification, error: verificationError } = await supabase.rpc("verify_signup_whatsapp_otp", {
      p_phone: phone,
      p_email: email,
      p_otp_hash: codeHash,
    });
    if (verificationError) throw new Error(`Could not verify the WhatsApp code: ${verificationError.message}`);
    if (verification !== "verified") {
      const errors: Record<string, string> = {
        missing: "Request a WhatsApp code before creating your account.",
        email_mismatch: "The email changed. Request a new WhatsApp code.",
        expired: "The WhatsApp code expired. Request a new one.",
        locked: "Too many incorrect codes. Request a new one.",
        invalid: "The WhatsApp code is incorrect.",
      };
      return json(
        { error: errors[verification] || "Could not verify the WhatsApp code." },
        verification === "locked" ? 429 : 400,
      );
    }

    const accountType = body.account_type === "premium" ? "premium" : "standard";
    const { data: authData, error: authError } = await supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { name, whatsapp_number: rawPhone, account_type: accountType },
    });
    if (authError || !authData.user) {
      const alreadyExists = authError?.message.toLowerCase().includes("already");
      return json(
        { error: alreadyExists ? "An account with this email already exists." : "Could not create the account." },
        alreadyExists ? 409 : 400,
      );
    }

    const trialExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const { data: profile, error: profileError } = await supabase
      .from("users")
      .update({
        username: email,
        password,
        name,
        whatsapp_number: rawPhone,
        user_type: accountType,
        expiration_date: trialExpiry,
        mobile_expiration_date: trialExpiry,
      })
      .eq("id", authData.user.id)
      .select("id, username, name, whatsapp_number, expiration_date, user_type, line_id")
      .maybeSingle();

    if (profileError || !profile) {
      const { error: cleanupError } = await supabase.auth.admin.deleteUser(authData.user.id);
      if (cleanupError) console.error("Could not remove incomplete signup user:", cleanupError.message);
      if (profileError?.code === "23505") {
        return json({ error: "This WhatsApp number is already registered to an account." }, 409);
      }
      console.error("Could not finish signup profile:", profileError?.message || "profile row missing");
      return json({ error: "Could not finish setting up the account." }, 500);
    }

    const { error: otpCleanupError } = await supabase
      .from("signup_whatsapp_otps")
      .delete()
      .eq("phone", phone);
    if (otpCleanupError) console.error("Could not remove used WhatsApp code:", otpCleanupError.message);

    return json({ success: true, profile });
  } catch (error) {
    console.error("WhatsApp OTP signup failed:", error instanceof Error ? error.message : error);
    return json({ error: "Account registration failed. Please try again." }, 500);
  }
});

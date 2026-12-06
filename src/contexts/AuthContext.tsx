import { createContext, useContext, useState, useEffect, ReactNode } from "react";
import { supabase } from "@/lib/supabase";

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string;
const ANON_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_DEFAULT_KEY as string;
const DB_HEADERS = { "apikey": ANON_KEY, "Authorization": `Bearer ${ANON_KEY}` };
const DB_JSON_HEADERS = { ...DB_HEADERS, "Content-Type": "application/json" };

export interface UserProfile {
  id: string;
  username: string;
  name: string;
  whatsapp_number: string;
  expiration_date: string;
  user_type: string;
  line_id?: number;
}

interface AuthContextType {
  user: UserProfile | null;
  isLoading: boolean;
  login: (username: string, password: string) => Promise<{ success: boolean; error?: string }>;
  sendSignupOtp: (email: string, phone: string) => Promise<{ success: boolean; error?: string }>;
  register: (fields: { username: string; password: string; name: string; whatsapp_number: string; otp_code: string; account_type?: string }) => Promise<{ success: boolean; error?: string }>;
  logout: () => Promise<void>;
  updatePassword: (currentPassword: string, newPassword: string) => Promise<{ success: boolean; error?: string }>;
  refreshUser: () => Promise<void>;
}

const USER_SELECT = "id, username, name, whatsapp_number, expiration_date, user_type, line_id";

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const fetchProfileById = async (id: string): Promise<UserProfile | null> => {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/users?id=eq.${id}&select=${encodeURIComponent(USER_SELECT)}&limit=1`,
      { headers: DB_HEADERS }
    );
    if (!res.ok) return null;
    const rows = await res.json();
    return rows?.[0] ?? null;
  };

  useEffect(() => {
    // Restore session from localStorage — no SDK calls that could hang
    const stored = localStorage.getItem("realtv_user");
    if (stored) {
      try { setUser(JSON.parse(stored)); } catch { localStorage.removeItem("realtv_user"); }
    }
    setIsLoading(false);
  }, []);

  const login = async (username: string, password: string) => {
    const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
    const ANON_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_DEFAULT_KEY;

    let resp: Response;
    try {
      resp = await fetch(
        `${SUPABASE_URL}/rest/v1/users?username=eq.${encodeURIComponent(username)}&select=${encodeURIComponent(USER_SELECT + ",password")}&limit=1`,
        {
          headers: {
            "apikey": ANON_KEY,
            "Authorization": `Bearer ${ANON_KEY}`,
          },
        }
      );
    } catch {
      return { success: false, error: "Network error — cannot reach database" };
    }

    const rows = await resp.json();

    if (!resp.ok) {
      return { success: false, error: `DB error: ${rows?.message ?? resp.status}` };
    }
    if (!rows || rows.length === 0) {
      return { success: false, error: "Invalid username or password" };
    }

    const row = rows[0];
    if (row.password !== password) {
      return { success: false, error: "Invalid username or password" };
    }

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { password: _pw, ...profile } = row;
    setUser(profile as UserProfile);
    localStorage.setItem("realtv_user", JSON.stringify(profile));
    return { success: true };
  };

  const sendSignupOtp = async (email: string, phone: string) => {
    try {
      const response = await fetch(`${SUPABASE_URL}/functions/v1/email-otp-signup`, {
        method: "POST",
        headers: DB_JSON_HEADERS,
        body: JSON.stringify({ action: "send_otp", email, phone }),
      });
      const data = await response.json().catch(() => ({})) as { error?: string };
      return response.ok
        ? { success: true }
        : { success: false, error: data.error || "Could not send the WhatsApp code. Please try again." };
    } catch {
      return { success: false, error: "Could not send the WhatsApp code. Please try again." };
    }
  };

  const register = async (fields: { username: string; password: string; name: string; whatsapp_number: string; otp_code: string; account_type?: string }) => {
    let response: Response;
    try {
      response = await fetch(`${SUPABASE_URL}/functions/v1/email-otp-signup`, {
        method: "POST",
        headers: DB_JSON_HEADERS,
        body: JSON.stringify({
          action: "register",
          email: fields.username,
          password: fields.password,
          name: fields.name,
          phone: fields.whatsapp_number,
          code: fields.otp_code,
          account_type: fields.account_type,
        }),
      });
    } catch {
      return { success: false, error: "Could not reach the registration service. Please try again." };
    }

    const data = await response.json().catch(() => ({})) as {
      error?: string;
      success?: boolean;
      profile?: UserProfile;
    };
    if (!response.ok || !data.success || !data.profile) {
      return { success: false, error: data.error || "Registration failed. Please try again." };
    }

    setUser(data.profile);
    localStorage.setItem("realtv_user", JSON.stringify(data.profile));
    const { error: signOutError } = await supabase.auth.signOut();
    if (signOutError) console.error("Could not clear the signup auth session:", signOutError.message);
    return { success: true };
  };

  const logout = async () => {
    setUser(null);
    localStorage.removeItem("realtv_user");
    // Fire-and-forget sign out of Supabase Auth if there was a session
    supabase.auth.signOut().catch((error: unknown) => {
      console.error("Could not sign out of Supabase Auth:", error);
    });
  };

  const updatePassword = async (currentPassword: string, newPassword: string) => {
    if (!user) return { success: false, error: "Not logged in" };

    // Verify current password
    const verifyRes = await fetch(
      `${SUPABASE_URL}/rest/v1/users?id=eq.${user.id}&password=eq.${encodeURIComponent(currentPassword)}&select=id&limit=1`,
      { headers: DB_HEADERS }
    );
    const verified = await verifyRes.json();
    if (!verified?.[0]) return { success: false, error: "Current password is incorrect" };

    // Update password
    const updateRes = await fetch(`${SUPABASE_URL}/rest/v1/users?id=eq.${user.id}`, {
      method: "PATCH",
      headers: { ...DB_JSON_HEADERS, "Prefer": "return=minimal" },
      body: JSON.stringify({ password: newPassword }),
    });
    if (!updateRes.ok) {
      const err = await updateRes.json().catch(() => ({})) as { message?: string };
      return { success: false, error: err.message || "Failed to update password" };
    }
    return { success: true };
  };

  const refreshUser = async () => {
    if (!user) return;
    const profile = await fetchProfileById(user.id);
    if (profile) {
      setUser(profile);
      localStorage.setItem("realtv_user", JSON.stringify(profile));
    }
  };

  return (
    <AuthContext.Provider value={{ user, isLoading, login, sendSignupOtp, register, logout, updatePassword, refreshUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within an AuthProvider");
  return context;
}

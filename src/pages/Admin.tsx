import { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const ANON_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_DEFAULT_KEY;
const DB_HEADERS = { "apikey": ANON_KEY, "Authorization": `Bearer ${ANON_KEY}`, "Content-Type": "application/json" };
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Users, CheckCircle, XCircle, Shield, Search, Send, MessageSquare, ImagePlus, X, Upload, Trash2, Pencil, UserPlus, Mail, Store, Coins, KeyRound, History, RotateCcw, Square } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { EFTApprovals } from "@/components/admin/EFTApprovals";
import {
  applyResults,
  computeFingerprint,
  createCampaign,
  deleteCampaign,
  loadCampaigns,
  notReceivedIds,
  saveCampaign,
  type WaCampaign,
  type WaCampaignResult,
} from "@/lib/whatsappTracking";

/** Recipients per edge-function call — keeps every call well under the Free-plan 150s limit */
const WA_CHUNK_SIZE = 50;

interface SubscriptionUser {
  id: string;
  username: string;
  name: string;
  whatsapp_number: string;
  expiration_date: string;
  user_type: string;
  line_id: string | null;
  credits: number;
  created_by: string | null;
  created_at: string;
}

const EXPIRY_DURATIONS = [
  { months: 1, label: "1 month" },
  { months: 2, label: "2 months" },
  { months: 3, label: "3 months" },
  { months: 6, label: "6 months" },
  { months: 12, label: "1 year" },
];

const addMonthsToDate = (date: Date, months: number) => {
  const result = new Date(date);
  const day = result.getDate();
  result.setDate(1);
  result.setMonth(result.getMonth() + months);
  const lastDayOfMonth = new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate();
  result.setDate(Math.min(day, lastDayOfMonth));
  return result;
};

export default function AdminPage() {
  const { user, login } = useAuth();
  const { toast } = useToast();
  const [users, setUsers] = useState<SubscriptionUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");

  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "expired" | "new">("all");
  const [newUsersDays, setNewUsersDays] = useState<1 | 2 | 3 | 7>(7);
  const [showTable, setShowTable] = useState(false);

  // Admin login form state
  const [adminUsername, setAdminUsername] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [loginLoading, setLoginLoading] = useState(false);

  // Bulk messaging state
  const [selectedUserIds, setSelectedUserIds] = useState<Set<string>>(new Set());
  const [msgTarget, setMsgTarget] = useState<"expired" | "active" | "all" | "selected" | "new">("expired");
  const [msgText, setMsgText] = useState("");
  const [msgLinkUrl, setMsgLinkUrl] = useState("");
  const [msgImageUrl, setMsgImageUrl] = useState("");
  const [imageUploading, setImageUploading] = useState(false);
  const [msgSending, setMsgSending] = useState(false);
  const [msgResult, setMsgResult] = useState<{
    sent: number;
    failed: number;
    skippedNoPhone: number;
    skippedAlreadyReceived?: number;
    notReceived?: number;
    stopped?: boolean;
    failedList?: { name: string; error: string }[];
    errorMsg?: string;
  } | null>(null);

  // WhatsApp delivery tracking (browser-local — see src/lib/whatsappTracking.ts)
  const [waSkipReceived, setWaSkipReceived] = useState(true);
  const [waCampaign, setWaCampaign] = useState<WaCampaign | null>(null);
  const [waCampaigns, setWaCampaigns] = useState<WaCampaign[]>([]);
  const [waProgress, setWaProgress] = useState<{ batch: number; totalBatches: number; sent: number; failed: number } | null>(null);
  const [waTrackedOpen, setWaTrackedOpen] = useState(true);
  const waStopRef = useRef(false);

  // Bulk email state
  const [emailTarget, setEmailTarget] = useState<"expired" | "active" | "all" | "selected">("expired");
  const [emailSubject, setEmailSubject] = useState("");
  const [emailHtml, setEmailHtml] = useState("");
  const [emailSender, setEmailSender] = useState<"renew@realtv.co.za" | "sales@realtv.co.za">("renew@realtv.co.za");
  const [emailSending, setEmailSending] = useState(false);
  const [emailResult, setEmailResult] = useState<{ sent: number; failed: number; skippedNoEmail: number; errorMsg?: string; errors?: string[] } | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<{ type: "single"; userId: string; name: string } | { type: "selected" } | { type: "all" } | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Expiry date editing
  const [editingExpiryId, setEditingExpiryId] = useState<string | null>(null);
  const [savingExpiryId, setSavingExpiryId] = useState<string | null>(null);

  // Password reset
  const [editingPwUser, setEditingPwUser] = useState<SubscriptionUser | null>(null);
  const [pwForm, setPwForm] = useState({ password: "", confirm: "" });
  const [savingPw, setSavingPw] = useState(false);

  // User type toggling
  const [savingUserTypeId, setSavingUserTypeId] = useState<string | null>(null);

  // Create user
  const [createUserOpen, setCreateUserOpen] = useState(false);
  const [createUserForm, setCreateUserForm] = useState({
    name: "",
    email: "",
    whatsapp: "",
    password: "",
    user_type: "standard" as "standard" | "premium",
    plan: "trial" as "trial" | "std-monthly" | "std-3month" | "std-6month" | "std-yearly",
  });
  const [createUserLoading, setCreateUserLoading] = useState(false);
  const [createUserError, setCreateUserError] = useState("");

  // View toggle: user subscriptions vs reseller management
  const [view, setView] = useState<"users" | "resellers" | "eft">("users");

  // Reseller management
  const [createResellerOpen, setCreateResellerOpen] = useState(false);
  const [createResellerForm, setCreateResellerForm] = useState({ name: "", email: "", whatsapp: "", password: "" });
  const [createResellerLoading, setCreateResellerLoading] = useState(false);
  const [createResellerError, setCreateResellerError] = useState("");
  const [grantTarget, setGrantTarget] = useState<SubscriptionUser | null>(null);
  const [grantForm, setGrantForm] = useState({ amount: "", note: "" });
  const [grantLoading, setGrantLoading] = useState(false);
  const [grantError, setGrantError] = useState("");

  const isAdmin = user?.user_type === "admin";

  useEffect(() => {
    // Restore admin credentials for the server-verified reseller edge function calls
    try {
      const stored = sessionStorage.getItem("realtv_admin_auth");
      if (stored) {
        const creds = JSON.parse(stored);
        setAdminUsername(creds.username || "");
        setAdminPassword(creds.password || "");
      }
    } catch {
      sessionStorage.removeItem("realtv_admin_auth");
    }
    if (isAdmin) {
      fetchUsers();
    }
  }, [isAdmin]);

  // Load the WhatsApp campaigns tracked in this browser
  useEffect(() => {
    if (isAdmin) setWaCampaigns(loadCampaigns());
  }, [isAdmin]);

  // Identify "the same message" while composing so we can show who would be skipped
  useEffect(() => {
    if (!msgText.trim()) {
      setWaCampaign(null);
      return;
    }
    let cancelled = false;
    computeFingerprint(msgText, msgLinkUrl, msgImageUrl).then((fp) => {
      if (cancelled) return;
      setWaCampaign((prev) => (prev?.fp === fp ? prev : loadCampaigns().find((c) => c.fp === fp) ?? null));
    });
    return () => { cancelled = true; };
  }, [msgText, msgLinkUrl, msgImageUrl]);

  const fetchUsers = async () => {
    setLoading(true);
    try {
      // Supabase caps each REST request at 1000 rows, so page through all users
      const PAGE_SIZE = 1000;
      const base =
        `${SUPABASE_URL}/rest/v1/users?select=id,username,name,whatsapp_number,expiration_date,user_type,line_id,credits,created_by,created_at&order=created_at.desc`;
      const all: SubscriptionUser[] = [];
      let offset = 0;
      while (true) {
        const res = await fetch(
          `${base}&limit=${PAGE_SIZE}&offset=${offset}`,
          { headers: DB_HEADERS }
        );
        if (!res.ok) throw new Error(`Failed to fetch users (status ${res.status})`);
        const page: SubscriptionUser[] = await res.json();
        all.push(...page);
        if (page.length < PAGE_SIZE) break;
        offset += PAGE_SIZE;
      }
      setUsers(all);
    } catch (err) {
      console.error("Error fetching users:", err);
    } finally {
      setLoading(false);
    }
  };

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError("");
    setLoginLoading(true);
    const result = await login(adminUsername, adminPassword);
    if (!result.success) {
      setLoginError(result.error || "Login failed");
    } else {
      // Keep admin credentials for edge functions that verify the admin server-side (reseller management)
      sessionStorage.setItem("realtv_admin_auth", JSON.stringify({ username: adminUsername, password: adminPassword }));
    }
    setLoginLoading(false);
  };

  const toggleUserSelection = (userId: string) => {
    setSelectedUserIds((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  };

  const toggleAllVisible = () => {
    const visibleIds = filteredUsers.map((u) => u.id);
    const allSelected = visibleIds.every((id) => selectedUserIds.has(id));
    setSelectedUserIds((prev) => {
      const next = new Set(prev);
      visibleIds.forEach((id) => (allSelected ? next.delete(id) : next.add(id)));
      return next;
    });
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImageUploading(true);
    try {
      const ext = file.name.split(".").pop() || "jpg";
      const fileName = `admin-msg/${Date.now()}.${ext}`;
      const uploadRes = await fetch(`${SUPABASE_URL}/storage/v1/object/message-images/${fileName}`, {
        method: "POST",
        headers: { "apikey": ANON_KEY, "Authorization": `Bearer ${ANON_KEY}`, "Content-Type": file.type, "x-upsert": "true" },
        body: file,
      });
      if (!uploadRes.ok) throw new Error("Upload failed");
      setMsgImageUrl(`${SUPABASE_URL}/storage/v1/object/public/message-images/${fileName}`);
    } catch (err: unknown) {
      console.error("Image upload failed:", err);
      alert("Image upload failed: " + (err instanceof Error ? err.message : "Unknown error"));
    }
    setImageUploading(false);
    e.target.value = "";
  };

  /** Send `recipientIds` in 50-person batches, persisting progress after every batch. */
  const runWaSend = async (
    recipientIds: string[],
    campaign: WaCampaign,
    skipped: { noPhone: number; duplicatePhone: number; alreadyReceived: number }
  ) => {
    if (!user || recipientIds.length === 0) return;
    setMsgSending(true);
    setMsgResult(null);
    setWaProgress(null);
    waStopRef.current = false;

    const totalBatches = Math.ceil(recipientIds.length / WA_CHUNK_SIZE);
    const nameById = new Map(users.map((u) => [u.id, u.name || u.username || u.whatsapp_number]));
    let working = campaign;
    let sent = 0;
    let failed = 0;
    let stopped = false;
    let errorMsg: string | undefined;
    const failedList: { name: string; error: string }[] = [];

    for (let batch = 0; batch < totalBatches; batch++) {
      if (waStopRef.current) { stopped = true; break; }
      setWaProgress({ batch: batch + 1, totalBatches, sent, failed });
      const chunk = recipientIds.slice(batch * WA_CHUNK_SIZE, (batch + 1) * WA_CHUNK_SIZE);
      try {
        const response = await fetch(`${SUPABASE_URL}/functions/v1/send-bulk-whatsapp`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": `Bearer ${ANON_KEY}`, "apikey": ANON_KEY },
          body: JSON.stringify({
            message: campaign.message,
            target: "selected",
            userIds: chunk,
            adminUserId: user.id,
            campaignKey: campaign.fp,
            ...(campaign.linkUrl.trim() ? { linkUrl: campaign.linkUrl.trim() } : {}),
            ...(campaign.imageUrl.trim() ? { imageUrl: campaign.imageUrl.trim() } : {}),
          }),
        });
        const text = await response.text();
        let data;
        try { data = JSON.parse(text); } catch { throw new Error(`Status ${response.status}: ${text.slice(0, 200)}`); }
        if (!response.ok) throw new Error(data.error || `Status ${response.status}: ${text.slice(0, 200)}`);
        if (data.version !== 3 || !Array.isArray(data.results)) {
          throw new Error(`The deployed send-bulk-whatsapp function is out of date (version ${data.version ?? "old"}). Deploy the updated function from supabase/functions/send-bulk-whatsapp, then try again.`);
        }
        const results: WaCampaignResult[] = data.results;
        sent += results.filter((r) => r.status === "sent").length;
        failed += results.filter((r) => r.status === "failed").length;
        for (const r of results) {
          if (r.status === "failed") failedList.push({ name: nameById.get(r.userId) || r.userId, error: r.error || "Unknown error" });
        }
        working = applyResults(working, results);
      } catch (err: unknown) {
        console.error("Bulk message error:", err);
        errorMsg = err instanceof Error ? err.message : "Unknown error";
        break; // this batch and the rest stay "not received" — resumable
      }
      // Persist after every batch so a closed tab loses at most one batch
      const saved = saveCampaign(working);
      setWaCampaign(working);
      setWaCampaigns(saved);
    }

    setWaProgress(null);
    setMsgSending(false);
    const remaining = notReceivedIds(working).length;
    setMsgResult({
      sent,
      failed,
      skippedNoPhone: skipped.noPhone,
      skippedAlreadyReceived: skipped.alreadyReceived,
      notReceived: remaining,
      stopped,
      failedList: failedList.slice(0, 25),
      errorMsg,
    });

    if (errorMsg) {
      toast({ title: "WhatsApp send failed", description: errorMsg, variant: "destructive" });
    } else if (stopped) {
      toast({ title: "Send stopped", description: `${remaining} people still haven't received this message — use "Resend to not-received" to finish.` });
    } else if (failed > 0) {
      toast({ title: `${failed} WhatsApp message${failed === 1 ? "" : "s"} failed`, description: `${sent} sent. Failed recipients are listed in the result — use "Resend to not-received" to retry.`, variant: "destructive" });
    } else {
      toast({ title: "WhatsApp messages queued", description: `${sent} accepted by Reawap${remaining > 0 ? ` · ${remaining} still not queued` : ""}.` });
    }
  };

  const sendBulkMessage = async () => {
    if (!msgText.trim() || !user) return;
    if (msgTarget === "selected" && selectedUserIds.size === 0) return;
    if (msgTarget === "new" && newUsersForMsg.length === 0) return;
    if (waPlan.eligible.length === 0) {
      setMsgResult({ sent: 0, failed: 0, skippedNoPhone: waPlan.noPhone, notReceived: 0 });
      return;
    }

    const fp = await computeFingerprint(msgText, msgLinkUrl, msgImageUrl);
    const existing = loadCampaigns().find((c) => c.fp === fp) ?? null;
    const targeted = existing
      ? Array.from(new Set([...existing.targeted, ...waPlan.eligible.map((u) => u.id)]))
      : waPlan.eligible.map((u) => u.id);
    const campaign = existing
      ? { ...existing, targeted, target: msgTarget, updatedAt: new Date().toISOString() }
      : createCampaign(fp, msgText, msgLinkUrl, msgImageUrl, msgTarget, targeted);

    const receivedSet = new Set(campaign.received);
    const alreadyReceived = waSkipReceived
      ? waPlan.eligible.reduce((n, u) => n + (receivedSet.has(u.id) ? 1 : 0), 0)
      : 0;
    const receivers = (waSkipReceived ? waPlan.eligible.filter((u) => !receivedSet.has(u.id)) : waPlan.eligible)
      .map((u) => u.id);

    if (receivers.length === 0) {
      setMsgResult({
        sent: 0,
        failed: 0,
        skippedNoPhone: waPlan.noPhone,
        skippedAlreadyReceived: alreadyReceived,
        notReceived: 0,
      });
      return;
    }

    setWaCampaign(campaign);
    setWaCampaigns(saveCampaign(campaign));
    await runWaSend(receivers, campaign, {
      noPhone: waPlan.noPhone,
      duplicatePhone: waPlan.duplicatePhone,
      alreadyReceived,
    });
  };

  /** Resume / retry: send only to people who have not been confirmed as received yet. */
  const resendUnreceived = async () => {
    if (!waCampaign || !user) return;
    const ids = notReceivedIds(waCampaign);
    if (ids.length === 0) return;
    await runWaSend(ids, waCampaign, { noPhone: 0, duplicatePhone: 0, alreadyReceived: 0 });
  };

  const stopWaSend = () => {
    waStopRef.current = true;
  };

  const removeTrackedCampaign = (fp: string) => {
    setWaCampaigns(deleteCampaign(fp));
    if (waCampaign?.fp === fp) setWaCampaign(null);
  };

  const sendBulkEmail = async () => {
    if (!emailSubject.trim() || !user) return;
    if (emailTarget === "selected" && selectedUserIds.size === 0) return;
    setEmailSending(true);
    setEmailResult(null);
    try {
      const body: Record<string, unknown> = {
        subject: emailSubject,
        htmlContent: emailHtml,
        textContent: emailHtml.replace(/<[^>]*>/g, ""),
        target: emailTarget,
        adminUserId: user.id,
        senderEmail: emailSender,
      };
      if (emailTarget === "selected") body.userIds = Array.from(selectedUserIds);
      const response = await fetch(
        `${SUPABASE_URL}/functions/v1/send-bulk-email`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": `Bearer ${ANON_KEY}`, "apikey": ANON_KEY },
          body: JSON.stringify(body),
        }
      );
      const text = await response.text();
      console.log("Email edge function response:", response.status, text);
      let data;
      try { data = JSON.parse(text); } catch { throw new Error(`Status ${response.status}: ${text.slice(0, 200)}`); }
      if (!response.ok) throw new Error(data.error || `Status ${response.status}: ${text.slice(0, 200)}`);
      setEmailResult({ sent: data.sent, failed: data.failed, skippedNoEmail: data.skippedNoEmail, errors: data.errors });
    } catch (err: unknown) {
      console.error("Bulk email error:", err);
      setEmailResult({ sent: 0, failed: -1, skippedNoEmail: 0, errorMsg: err instanceof Error ? err.message : "Unknown error" });
    }
    setEmailSending(false);
  };

  const now = new Date();

  const getStatus = (expirationDate: string) => {
    if (!expirationDate) return "expired";
    return new Date(expirationDate) > now ? "active" : "expired";
  };

  const activeUsers = users.filter((u) => getStatus(u.expiration_date) === "active");
  const expiredUsers = users.filter((u) => getStatus(u.expiration_date) === "expired");
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const newCutoff = new Date(now.getTime() - newUsersDays * 24 * 60 * 60 * 1000);
  const newUsers = users.filter((u) => u.created_at && new Date(u.created_at) >= new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000));
  const newUsersForMsg = users.filter((u) => u.user_type !== "admin" && u.created_at && new Date(u.created_at) >= newCutoff);

  // WhatsApp recipient plan — mirrors the edge function's target rules, dedupes phone numbers
  const waPlan = useMemo(() => {
    let pool: SubscriptionUser[];
    if (msgTarget === "selected") {
      pool = users.filter((u) => selectedUserIds.has(u.id));
    } else if (msgTarget === "new") {
      pool = newUsersForMsg;
    } else {
      const base = users.filter((u) => u.user_type !== "admin");
      const nowMs = Date.now();
      pool =
        msgTarget === "active"
          ? base.filter((u) => u.expiration_date && new Date(u.expiration_date).getTime() > nowMs)
          : msgTarget === "expired"
          ? base.filter((u) => !u.expiration_date || new Date(u.expiration_date).getTime() <= nowMs)
          : base;
    }
    const seenPhones = new Set<string>();
    const eligible: SubscriptionUser[] = [];
    let noPhone = 0;
    let duplicatePhone = 0;
    for (const u of pool) {
      const digits = (u.whatsapp_number || "").replace(/\D/g, "");
      if (!digits) { noPhone++; continue; }
      const phone = digits.startsWith("0") ? `27${digits.slice(1)}` : digits;
      if (seenPhones.has(phone)) { duplicatePhone++; continue; }
      seenPhones.add(phone);
      eligible.push(u);
    }
    return { eligible, noPhone, duplicatePhone };
  }, [users, msgTarget, selectedUserIds, newUsersForMsg]);

  const waAlreadyReceivedCount = useMemo(() => {
    const received = new Set(waCampaign?.received ?? []);
    return waPlan.eligible.reduce((n, u) => n + (received.has(u.id) ? 1 : 0), 0);
  }, [waPlan, waCampaign]);
  const waWillReceiveCount = waSkipReceived ? waPlan.eligible.length - waAlreadyReceivedCount : waPlan.eligible.length;
  const waNotReceivedCount = waCampaign ? notReceivedIds(waCampaign).length : 0;

  const filteredUsers = users.filter((u) => {
    const matchesSearch =
      u.name?.toLowerCase().includes(search.toLowerCase()) ||
      u.username?.toLowerCase().includes(search.toLowerCase()) ||
      u.whatsapp_number?.includes(search);
    const matchesStatus =
      statusFilter === "all" ? true :
      statusFilter === "new" ? (u.created_at && new Date(u.created_at) >= newCutoff) :
      getStatus(u.expiration_date) === statusFilter;
    return matchesSearch && matchesStatus;
  });

  const resellers = users.filter((u) => u.user_type === "reseller" || u.user_type === "sub_reseller");
  const resellerNameById = new Map(users.map((x) => [x.id, x.name || x.username]));

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      let body: { userIds?: string[]; deleteAll?: boolean; adminUserId: string };
      let deletedIds: Set<string>;

      if (deleteTarget.type === "single") {
        body = { userIds: [deleteTarget.userId], adminUserId: user!.id };
        deletedIds = new Set([deleteTarget.userId]);
      } else if (deleteTarget.type === "selected") {
        body = { userIds: Array.from(selectedUserIds), adminUserId: user!.id };
        deletedIds = new Set(selectedUserIds);
      } else {
        body = { deleteAll: true, adminUserId: user!.id };
        deletedIds = new Set(users.map((u) => u.id));
      }

      const response = await fetch(
        `${SUPABASE_URL}/functions/v1/delete-users`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": `Bearer ${ANON_KEY}`, "apikey": ANON_KEY },
          body: JSON.stringify(body),
        }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Status ${response.status}`);

      setUsers((prev) => prev.filter((u) => !deletedIds.has(u.id)));
      setSelectedUserIds((prev) => {
        const next = new Set(prev);
        deletedIds.forEach((id) => next.delete(id));
        return next;
      });
    } catch (err: unknown) {
      alert("Delete failed: " + (err instanceof Error ? err.message : "Unknown error"));
    }
    setDeleting(false);
    setDeleteTarget(null);
  };

  const startEditExpiry = (userId: string) => {
    setEditingExpiryId(userId);
  };

  const saveExpiry = async (userId: string, months: number) => {
    setSavingExpiryId(userId);
    try {
      const now = new Date();
      const currentExpiry = users.find((u) => u.id === userId)?.expiration_date;
      const parsedExpiry = currentExpiry ? new Date(currentExpiry) : null;
      const baseDate = parsedExpiry && !Number.isNaN(parsedExpiry.getTime()) && parsedExpiry > now
        ? parsedExpiry
        : now;
      baseDate.setHours(0, 0, 0, 0);
      const isoDate = addMonthsToDate(baseDate, months).toISOString();
      const res = await fetch(`${SUPABASE_URL}/rest/v1/users?id=eq.${userId}`, {
        method: "PATCH",
        headers: { ...DB_HEADERS, "Prefer": "return=minimal" },
        body: JSON.stringify({ expiration_date: isoDate, mobile_expiration_date: isoDate }),
      });
      if (!res.ok) throw new Error(await res.text());
      setUsers((prev) =>
        prev.map((u) => u.id === userId ? { ...u, expiration_date: isoDate } : u)
      );
      setEditingExpiryId(null);
    } catch (err: unknown) {
      alert("Update failed: " + (err instanceof Error ? err.message : "Unknown error"));
    }
    setSavingExpiryId(null);
  };

  const toggleUserType = async (u: SubscriptionUser) => {
    if (savingUserTypeId) return;
    const newType = u.user_type === "premium" ? "standard" : "premium";
    setSavingUserTypeId(u.id);
    try {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/users?id=eq.${u.id}`, {
        method: "PATCH",
        headers: { ...DB_HEADERS, "Prefer": "return=minimal" },
        body: JSON.stringify({ user_type: newType }),
      });
      if (!res.ok) throw new Error(await res.text());
      setUsers((prev) =>
        prev.map((usr) => usr.id === u.id ? { ...usr, user_type: newType } : usr)
      );
    } catch (err: unknown) {
      alert("Update failed: " + (err instanceof Error ? err.message : "Unknown error"));
    }
    setSavingUserTypeId(null);
  };

  const openPwReset = (u: SubscriptionUser) => {
    setEditingPwUser(u);
    setPwForm({ password: "", confirm: "" });
  };

  const savePassword = async () => {
    if (!editingPwUser) return;
    const target = editingPwUser;
    const pw = pwForm.password;
    if (pw.length < 4) {
      toast({ title: "Password too short", description: "Use at least 4 characters.", variant: "destructive" });
      return;
    }
    if (pw !== pwForm.confirm) {
      toast({ title: "Passwords do not match", variant: "destructive" });
      return;
    }
    setSavingPw(true);
    try {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/users?id=eq.${target.id}`, {
        method: "PATCH",
        headers: { ...DB_HEADERS, "Prefer": "return=minimal" },
        body: JSON.stringify({ password: pw }),
      });
      if (!res.ok) throw new Error(await res.text());
      setEditingPwUser(null);
      setPwForm({ password: "", confirm: "" });
      toast({ title: "Password updated", description: `Password changed for ${target.name || target.username}.` });
    } catch (err: unknown) {
      alert("Update failed: " + (err instanceof Error ? err.message : "Unknown error"));
    }
    setSavingPw(false);
  };

  const getDaysRemaining = (expirationDate: string) => {
    if (!expirationDate) return null;
    const diff = new Date(expirationDate).getTime() - now.getTime();
    return Math.ceil(diff / (1000 * 60 * 60 * 24));
  };

  const generatePassword = () => {
    const chars = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
    return Array.from({ length: 10 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
  };

  const PLAN_LABELS: Record<string, string> = {
    trial: "1-Day Free Trial",
    "std-monthly": "1 Month",
    "std-3month": "3 Months",
    "std-6month": "6 Months",
    "std-yearly": "1 Year",
  };

  const handleCreateUser = async () => {
    setCreateUserError("");
    const name = createUserForm.name.trim();
    const email = createUserForm.email.trim().toLowerCase();
    const whatsapp = createUserForm.whatsapp.trim();
    if (!name || !email || !whatsapp) {
      setCreateUserError("Name, email and WhatsApp number are required.");
      return;
    }
    setCreateUserLoading(true);
    try {
      const password = createUserForm.password.trim() || generatePassword();

      // Check for duplicate email
      const checkRes = await fetch(
        `${SUPABASE_URL}/rest/v1/users?username=eq.${encodeURIComponent(email)}&select=id&limit=1`,
        { headers: DB_HEADERS }
      );
      const existing = await checkRes.json();
      if (existing?.length > 0) {
        setCreateUserError("A user with this email already exists.");
        setCreateUserLoading(false);
        return;
      }

      // Insert user
      const PLAN_DAYS: Record<string, number> = {
        trial: 1, "std-monthly": 30, "std-3month": 90, "std-6month": 180, "std-yearly": 365,
      };
      const expirationDate = new Date();
      expirationDate.setDate(expirationDate.getDate() + (PLAN_DAYS[createUserForm.plan] ?? 1));

      const insertRes = await fetch(`${SUPABASE_URL}/rest/v1/users`, {
        method: "POST",
        headers: { ...DB_HEADERS, "Content-Type": "application/json", "Prefer": "return=representation" },
        body: JSON.stringify({ username: email, password, name, whatsapp_number: whatsapp, user_type: createUserForm.user_type, expiration_date: expirationDate.toISOString() }),
      });
      if (!insertRes.ok) throw new Error(await insertRes.text());
      const [newUser] = await insertRes.json();

      // Send WhatsApp welcome message with the new user's login details
      const planLabel = PLAN_LABELS[createUserForm.plan] ?? createUserForm.plan;
      const message =
        `🎉 *Welcome to RealTV, ${name}!*\n\n` +
        `Your *${planLabel} subscription* has been activated! 📺\n\n` +
        `*Your login details:*\n` +
        `• Username: ${email}\n` +
        `• Password: ${password}\n\n` +
        `Download the RealTV app and start streaming now!\n\n` +
        `If you need help, just reply to this message. Enjoy! 🚀`;
      await fetch(`${SUPABASE_URL}/functions/v1/send-bulk-whatsapp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${ANON_KEY}`, "apikey": ANON_KEY },
        body: JSON.stringify({ message, target: "selected", userIds: [newUser.id], adminUserId: user!.id, campaignKey: `welcome-${newUser.id}` }),
      });

      await fetchUsers();
      setShowTable(true);
      setStatusFilter("all");
      setCreateUserOpen(false);
      setCreateUserForm({ name: "", email: "", whatsapp: "", password: "", user_type: "standard", plan: "trial" });
    } catch (err: unknown) {
      setCreateUserError(err instanceof Error ? err.message : "Failed to create user");
    }
    setCreateUserLoading(false);
  };

  // ----- Reseller management (server-verified via the admin-resellers edge function) -----
  const callAdminResellers = async (payload: Record<string, unknown>) => {
    if (!adminUsername || !adminPassword) {
      throw new Error("Admin session expired — please sign out and sign in again, then retry.");
    }
    const res = await fetch(`${SUPABASE_URL}/functions/v1/admin-resellers`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "apikey": ANON_KEY, "Authorization": `Bearer ${ANON_KEY}` },
      body: JSON.stringify({ ...payload, adminUsername, adminPassword }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
    return data;
  };

  const handleCreateReseller = async () => {
    setCreateResellerError("");
    const name = createResellerForm.name.trim();
    const email = createResellerForm.email.trim().toLowerCase();
    const whatsapp = createResellerForm.whatsapp.trim();
    const password = createResellerForm.password.trim();
    if (!name || !email || !whatsapp || !password) {
      setCreateResellerError("Name, email, WhatsApp number and password are required.");
      return;
    }
    setCreateResellerLoading(true);
    try {
      await callAdminResellers({ action: "create", name, email, whatsapp, password });
      toast({ title: "Reseller created", description: `${name} can now sign in at /reseller` });
      setCreateResellerOpen(false);
      setCreateResellerForm({ name: "", email: "", whatsapp: "", password: "" });
      await fetchUsers();
    } catch (err: unknown) {
      setCreateResellerError(err instanceof Error ? err.message : "Failed to create reseller");
    }
    setCreateResellerLoading(false);
  };

  const handleGrantCredits = async () => {
    if (!grantTarget) return;
    setGrantError("");
    const amount = parseInt(grantForm.amount, 10);
    if (!Number.isFinite(amount) || amount === 0) {
      setGrantError("Enter a non-zero whole number (use a negative number to deduct).");
      return;
    }
    setGrantLoading(true);
    try {
      const data = await callAdminResellers({ action: "grant", resellerId: grantTarget.id, amount, note: grantForm.note.trim() });
      setUsers((prev) => prev.map((u) => (u.id === grantTarget.id ? { ...u, credits: data.credits } : u)));
      toast({
        title: amount > 0 ? "Credits added" : "Credits deducted",
        description: `${grantTarget.name || grantTarget.username} now has ${data.credits} credits`,
      });
      setGrantTarget(null);
      setGrantForm({ amount: "", note: "" });
    } catch (err: unknown) {
      setGrantError(err instanceof Error ? err.message : "Failed to update credits");
    }
    setGrantLoading(false);
  };

  // Not logged in or not admin — show login form
  if (!user || !isAdmin) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center px-4">
        <Card className="w-full max-w-md bg-gray-900 border-gray-800">
          <CardHeader className="text-center">
            <div className="mx-auto mb-4 w-12 h-12 rounded-full bg-red-600/20 flex items-center justify-center">
              <Shield className="w-6 h-6 text-red-500" />
            </div>
            <CardTitle className="text-white text-xl">Admin Portal</CardTitle>
            <p className="text-gray-400 text-sm">Sign in with your admin account</p>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleAdminLogin} className="space-y-4">
              <Input
                placeholder="Email"
                value={adminUsername}
                onChange={(e) => setAdminUsername(e.target.value)}
                className="bg-gray-800 border-gray-700 text-white"
                required
              />
              <Input
                type="password"
                placeholder="Password"
                value={adminPassword}
                onChange={(e) => setAdminPassword(e.target.value)}
                className="bg-gray-800 border-gray-700 text-white"
                required
              />
              {loginError && <p className="text-red-500 text-sm">{loginError}</p>}
              {user && !isAdmin && (
                <p className="text-red-500 text-sm">Access denied. Admin accounts only.</p>
              )}
              <Button
                type="submit"
                className="w-full bg-red-600 hover:bg-red-700"
                disabled={loginLoading}
              >
                {loginLoading ? "Signing in..." : "Sign In"}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-black text-white px-3 py-5 sm:px-4 sm:py-8">
      <div className="max-w-6xl mx-auto space-y-6 sm:space-y-8">
        {/* Header — stacked on mobile, row on larger screens */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="shrink-0">
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <Shield className="w-6 h-6 text-red-500" />
              Admin
            </h1>
            <p className="text-gray-400 text-sm mt-1">Subscription overview</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            {/* View toggle */}
            <div className="flex items-center gap-1 bg-gray-900 border border-gray-800 rounded-lg p-1">
              <button
                onClick={() => setView("users")}
                className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors flex-1 ${view === "users" ? "bg-red-600 text-white" : "text-gray-400 hover:text-white"}`}
              >
                Users
              </button>
              <button
                onClick={() => setView("resellers")}
                className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors flex-1 ${view === "resellers" ? "bg-red-600 text-white" : "text-gray-400 hover:text-white"}`}
              >
                Resellers
              </button>
              <button
                onClick={() => setView("eft")}
                className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors flex-1 ${view === "eft" ? "bg-red-600 text-white" : "text-gray-400 hover:text-white"}`}
              >
                EFT Proofs
              </button>
            </div>
            {view === "users" ? (
              <Button variant="outline" size="sm" onClick={() => { setCreateUserError(""); setCreateUserOpen(true); }}>
                <UserPlus className="w-4 h-4 mr-1.5" />
                Create User
              </Button>
            ) : view === "resellers" ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setCreateResellerError("");
                  setCreateResellerForm({ name: "", email: "", whatsapp: "", password: "" });
                  setCreateResellerOpen(true);
                }}
              >
                <UserPlus className="w-4 h-4 mr-1.5" />
                Create Reseller
              </Button>
            ) : null}
            {view !== "eft" && (
              <Button variant="outline" size="sm" onClick={fetchUsers} disabled={loading}>
                {loading ? "Refreshing..." : "Refresh"}
              </Button>
            )}
          </div>
        </div>

        {/* Stats Cards — click to filter */}
        {view === "eft" && user && <EFTApprovals adminUserId={user.id} />}

        {view === "users" && <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
          <Card
            className={`bg-gray-900 border-2 cursor-pointer transition-colors ${
              statusFilter === "all" ? "border-blue-500" : "border-gray-800 hover:border-gray-600"
            }`}
            onClick={() => { setStatusFilter("all"); setShowTable(true); }}
          >
            <CardContent className="pt-4 sm:pt-6 px-3 sm:px-6">
              <div className="flex items-center gap-2 sm:gap-4">
                <div className="p-2 sm:p-3 rounded-full bg-blue-600/20 shrink-0">
                  <Users className="w-4 h-4 sm:w-6 sm:h-6 text-blue-400" />
                </div>
                <div className="min-w-0">
                  <p className="text-gray-400 text-xs sm:text-sm truncate">Total Users</p>
                  <p className="text-xl sm:text-3xl font-bold text-white">{users.length}</p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card
            className={`bg-gray-900 border-2 cursor-pointer transition-colors ${
              statusFilter === "active" ? "border-green-500" : "border-gray-800 hover:border-gray-600"
            }`}
            onClick={() => { setStatusFilter("active"); setShowTable(true); }}
          >
            <CardContent className="pt-4 sm:pt-6 px-3 sm:px-6">
              <div className="flex items-center gap-2 sm:gap-4">
                <div className="p-2 sm:p-3 rounded-full bg-green-600/20 shrink-0">
                  <CheckCircle className="w-4 h-4 sm:w-6 sm:h-6 text-green-400" />
                </div>
                <div className="min-w-0">
                  <p className="text-gray-400 text-xs sm:text-sm truncate">Active Users</p>
                  <p className="text-xl sm:text-3xl font-bold text-green-400">{activeUsers.length}</p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card
            className={`bg-gray-900 border-2 cursor-pointer transition-colors ${
              statusFilter === "expired" ? "border-red-500" : "border-gray-800 hover:border-gray-600"
            }`}
            onClick={() => { setStatusFilter("expired"); setShowTable(true); }}
          >
            <CardContent className="pt-4 sm:pt-6 px-3 sm:px-6">
              <div className="flex items-center gap-2 sm:gap-4">
                <div className="p-2 sm:p-3 rounded-full bg-red-600/20 shrink-0">
                  <XCircle className="w-4 h-4 sm:w-6 sm:h-6 text-red-400" />
                </div>
                <div className="min-w-0">
                  <p className="text-gray-400 text-xs sm:text-sm truncate">Expired Users</p>
                  <p className="text-xl sm:text-3xl font-bold text-red-400">{expiredUsers.length}</p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card
            className={`bg-gray-900 border-2 cursor-pointer transition-colors ${
              statusFilter === "new" ? "border-yellow-500" : "border-gray-800 hover:border-gray-600"
            }`}
            onClick={() => { setStatusFilter("new"); setShowTable(true); }}
          >
            <CardContent className="pt-4 sm:pt-6 px-3 sm:px-6">
              <div className="flex items-center gap-2 sm:gap-4">
                <div className="p-2 sm:p-3 rounded-full bg-yellow-600/20 shrink-0">
                  <UserPlus className="w-4 h-4 sm:w-6 sm:h-6 text-yellow-400" />
                </div>
                <div className="min-w-0">
                  <p className="text-gray-400 text-xs sm:text-sm truncate">New Users</p>
                  <p className="text-xl sm:text-3xl font-bold text-yellow-400">{newUsers.length}</p>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>}

        {/* Resellers management */}
        {view === "resellers" && (
          <Card className="bg-gray-900 border-gray-800">
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle className="text-white flex items-center gap-2">
                  <Store className="w-5 h-5 text-purple-400" />
                  Resellers
                </CardTitle>
                <Badge variant="outline" className="border-gray-700 text-gray-400">
                  {resellers.length} reseller{resellers.length === 1 ? "" : "s"}
                </Badge>
              </div>
            </CardHeader>
            <CardContent>
              {loading ? (
                <p className="text-gray-400 text-center py-8">Loading resellers...</p>
              ) : resellers.length === 0 ? (
                <p className="text-center text-gray-500 py-8">
                  No resellers yet — click "Create Reseller" to add one.
                </p>
              ) : (
                <>
                  {/* Mobile card list — visible on small screens */}
                  <div className="md:hidden space-y-3">
                    {resellers.map((r) => (
                      <div key={r.id} className="rounded-lg border border-gray-800 bg-gray-800/20 p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-white font-medium truncate">{r.name || "—"}</span>
                          <Badge className="bg-amber-600/20 text-amber-400 hover:bg-amber-600/30 shrink-0">
                            <Coins className="w-3 h-3 mr-1" />
                            {r.credits ?? 0}
                          </Badge>
                        </div>
                        <div className="flex items-center gap-1.5 text-gray-400 text-sm min-w-0">
                          <span className="truncate">{r.username}</span>
                          {r.user_type === "sub_reseller" && (
                            <Badge variant="outline" className="border-fuchsia-700 text-fuchsia-400 shrink-0 text-[10px] px-1.5 py-0">
                              Sub of {resellerNameById.get(r.created_by ?? "") || "reseller"}
                            </Badge>
                          )}
                        </div>
                        <div className="flex items-center justify-between text-sm pl-0 pt-1 border-t border-gray-800">
                          <span className="text-gray-300">{r.whatsapp_number || "No number"}</span>
                          <span className="text-gray-500 text-xs">
                            {r.created_at ? new Date(r.created_at).toLocaleDateString("en-ZA") : "—"}
                          </span>
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          className="border-green-700 text-green-400 hover:bg-green-900/20 w-full sm:w-auto"
                          onClick={() => { setGrantTarget(r); setGrantForm({ amount: "", note: "" }); setGrantError(""); }}
                        >
                          <Coins className="w-4 h-4 mr-1" />
                          Grant Credits
                        </Button>
                      </div>
                    ))}
                  </div>
                  {/* Desktop table — hidden on small screens */}
                  <div className="hidden md:block overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow className="border-gray-800 hover:bg-transparent">
                        <TableHead className="text-gray-400">Name</TableHead>
                        <TableHead className="text-gray-400">Email</TableHead>
                        <TableHead className="text-gray-400">WhatsApp</TableHead>
                        <TableHead className="text-gray-400">Credits</TableHead>
                        <TableHead className="text-gray-400">Created</TableHead>
                        <TableHead className="text-gray-400 w-32"></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {resellers.map((r) => (
                        <TableRow key={r.id} className="border-gray-800">
                          <TableCell className="text-white font-medium">
                            <div className="flex flex-col items-start gap-1">
                              <span>{r.name || "—"}</span>
                              {r.user_type === "sub_reseller" && (
                                <Badge variant="outline" className="border-fuchsia-700 text-fuchsia-400 w-fit">
                                  Sub of {resellerNameById.get(r.created_by ?? "") || "reseller"}
                                </Badge>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="text-gray-300">{r.username}</TableCell>
                          <TableCell className="text-gray-300">{r.whatsapp_number || "—"}</TableCell>
                          <TableCell>
                            <Badge className="bg-amber-600/20 text-amber-400 hover:bg-amber-600/30">
                              <Coins className="w-3 h-3 mr-1" />
                              {r.credits ?? 0}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-gray-400 text-sm">
                            {r.created_at ? new Date(r.created_at).toLocaleDateString("en-ZA") : "—"}
                          </TableCell>
                          <TableCell>
                            <Button
                              variant="outline"
                              size="sm"
                              className="border-green-700 text-green-400 hover:bg-green-900/20"
                              onClick={() => { setGrantTarget(r); setGrantForm({ amount: "", note: "" }); setGrantError(""); }}
                            >
                              <Coins className="w-4 h-4 mr-1" />
                              Credits
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        )}

        {/* Search bar — users view only */}
        {view === "users" && (
        <div className="relative w-full sm:w-96">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" />
          <Input
            placeholder="Search users by name, email or phone..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9 bg-gray-900 border-gray-700 text-white"
          />
        </div>
        )}

        {/* Users Table */}
        {view === "users" && (showTable || search.trim().length > 0) && (
        <Card className="bg-gray-900 border-gray-800">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-white">
                {statusFilter === "all" ? "All Users" : statusFilter === "active" ? "Active Users" : statusFilter === "new" ? "New Users" : "Expired Users"}
              </CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                {statusFilter === "new" && (
                  <div className="flex items-center gap-1 bg-gray-800 rounded-lg p-1">
                    {([1, 2, 3, 7] as const).map((d) => (
                      <button
                        key={d}
                        onClick={() => setNewUsersDays(d)}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                          newUsersDays === d ? "bg-yellow-500 text-black" : "text-gray-400 hover:text-white"
                        }`}
                      >
                        {d}d
                      </button>
                    ))}
                  </div>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-gray-400 hover:text-white"
                  onClick={() => { setShowTable(false); setSearch(""); }}
                >
                  Hide
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {!loading && filteredUsers.length > 0 && (
              <div className="flex flex-wrap gap-2 mb-4">
                {selectedUserIds.size > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="border-red-700 text-red-400 hover:bg-red-900/20 flex-1 sm:flex-auto"
                    onClick={() => setDeleteTarget({ type: "selected" })}
                  >
                    <Trash2 className="w-4 h-4 mr-1" />
                    Delete Selected ({selectedUserIds.size})
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  className="border-red-900 text-red-500 hover:bg-red-900/20 flex-1 sm:flex-auto"
                  onClick={() => setDeleteTarget({ type: "all" })}
                >
                  <Trash2 className="w-4 h-4 mr-1" />
                  Delete All
                </Button>
              </div>
            )}
            {loading ? (
              <p className="text-gray-400 text-center py-8">Loading users...</p>
            ) : (
              <>
                {/* Mobile card list — visible on small screens */}
                <div className="md:hidden space-y-3">
                  {filteredUsers.length > 0 && (
                    <div className="flex items-center gap-2 pb-2 border-b border-gray-800">
                      <Checkbox
                        checked={filteredUsers.length > 0 && filteredUsers.every((u) => selectedUserIds.has(u.id))}
                        onCheckedChange={toggleAllVisible}
                        className="border-gray-600"
                      />
                      <span className="text-gray-400 text-sm">Select all ({filteredUsers.length})</span>
                    </div>
                  )}
                  {filteredUsers.length === 0 ? (
                    <p className="text-center text-gray-500 py-8">No users found</p>
                  ) : (
                    filteredUsers.map((u) => {
                      const status = getStatus(u.expiration_date);
                      const days = getDaysRemaining(u.expiration_date);
                      return (
                        <div
                          key={u.id}
                          className={`rounded-lg border p-3 space-y-2 ${
                            selectedUserIds.has(u.id) ? "border-gray-600 bg-gray-800/60" : "border-gray-800 bg-gray-800/20"
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            <Checkbox
                              checked={selectedUserIds.has(u.id)}
                              onCheckedChange={() => toggleUserSelection(u.id)}
                              className="border-gray-600 shrink-0"
                            />
                            <span className="text-white font-medium flex-1 truncate">{u.name || "—"}</span>
                            <Badge
                              variant={status === "active" ? "default" : "destructive"}
                              className={status === "active" ? "bg-green-600/20 text-green-400 hover:bg-green-600/30" : "bg-red-600/20 text-red-400 hover:bg-red-600/30"}
                            >
                              {status === "active" ? "Active" : "Expired"}
                            </Badge>
                          </div>
                          <div className="text-gray-400 text-sm truncate pl-6">{u.username}</div>
                          <div className="flex items-center gap-2 pl-6">
                            <button
                              onClick={() => toggleUserType(u)}
                              disabled={savingUserTypeId === u.id}
                              title="Click to toggle plan type"
                              className={`px-2 py-0.5 rounded-full text-xs font-semibold capitalize transition-colors ${
                                u.user_type === "premium"
                                  ? "bg-purple-600/20 text-purple-400 hover:bg-purple-600/40"
                                  : "bg-blue-600/20 text-blue-400 hover:bg-blue-600/40"
                              } ${savingUserTypeId === u.id ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
                            >
                              {savingUserTypeId === u.id ? "..." : (u.user_type || "standard")}
                            </button>
                          </div>
                          <div className="flex items-center justify-between pl-6">
                            <span className="text-gray-400 text-sm">{u.whatsapp_number || "No phone"}</span>
                            {days !== null && (
                              <span className={`text-sm font-medium ${days > 7 ? "text-green-400" : days > 0 ? "text-yellow-400" : "text-red-400"}`}>
                                {days > 0 ? `${days}d left` : `${Math.abs(days)}d ago`}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center justify-between pl-6 pt-1 border-t border-gray-800">
                            {editingExpiryId === u.id ? (
                              <div className="flex flex-wrap items-center gap-1">
                                {EXPIRY_DURATIONS.map(({ months, label }) => (
                                  <Button
                                    key={months}
                                    variant="outline"
                                    size="sm"
                                    className="h-7 border-gray-700 px-2 text-xs text-gray-300 hover:bg-gray-800 hover:text-white"
                                    onClick={() => saveExpiry(u.id, months)}
                                    disabled={savingExpiryId === u.id}
                                  >
                                    {savingExpiryId === u.id ? "..." : label}
                                  </Button>
                                ))}
                                <Button variant="ghost" size="sm" className="text-gray-400 hover:text-white px-1" onClick={() => setEditingExpiryId(null)} disabled={savingExpiryId === u.id}>
                                  <X className="w-4 h-4" />
                                </Button>
                              </div>
                            ) : (
                              <button
                                className="flex items-center gap-1 text-gray-400 text-sm hover:text-white transition-colors"
                                onClick={() => startEditExpiry(u.id)}
                              >
                                {u.expiration_date ? new Date(u.expiration_date).toLocaleDateString("en-ZA") : "No expiry"}
                                <Pencil className="w-3 h-3 ml-1" />
                              </button>
                            )}
                            <div className="flex items-center gap-1">
                              <Button
                                variant="ghost"
                                size="sm"
                                className="text-blue-500 hover:text-blue-400 hover:bg-blue-900/20 px-2 h-8"
                                onClick={() => openPwReset(u)}
                                title="Reset password"
                              >
                                <KeyRound className="w-4 h-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="text-red-500 hover:text-red-400 hover:bg-red-900/20 px-2 h-8"
                                onClick={() => setDeleteTarget({ type: "single", userId: u.id, name: u.name || u.username })}
                              >
                                <Trash2 className="w-4 h-4" />
                              </Button>
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
                {/* Desktop table — hidden on small screens */}
                <div className="hidden md:block overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="border-gray-800 hover:bg-transparent">
                    <TableHead className="text-gray-400 w-10">
                      <Checkbox
                        checked={filteredUsers.length > 0 && filteredUsers.every((u) => selectedUserIds.has(u.id))}
                        onCheckedChange={toggleAllVisible}
                        className="border-gray-600"
                      />
                    </TableHead>
                    <TableHead className="text-gray-400">Name</TableHead>
                    <TableHead className="text-gray-400">Email</TableHead>
                    <TableHead className="text-gray-400">WhatsApp</TableHead>
                    <TableHead className="text-gray-400">Plan</TableHead>
                    <TableHead className="text-gray-400">Expiry Date</TableHead>
                    <TableHead className="text-gray-400">Status</TableHead>
                    <TableHead className="text-gray-400">Days Left</TableHead>
                    <TableHead className="text-gray-400 w-10"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredUsers.map((u) => {
                    const status = getStatus(u.expiration_date);
                    const days = getDaysRemaining(u.expiration_date);
                    return (
                      <TableRow key={u.id} className={`border-gray-800 ${selectedUserIds.has(u.id) ? "bg-gray-800/50" : ""}`}>
                        <TableCell>
                          <Checkbox
                            checked={selectedUserIds.has(u.id)}
                            onCheckedChange={() => toggleUserSelection(u.id)}
                            className="border-gray-600"
                          />
                        </TableCell>
                        <TableCell className="text-white font-medium">{u.name || "—"}</TableCell>
                        <TableCell className="text-gray-300">{u.username}</TableCell>
                        <TableCell className="text-gray-300">{u.whatsapp_number || "—"}</TableCell>
                        <TableCell>
                          <button
                            onClick={() => toggleUserType(u)}
                            disabled={savingUserTypeId === u.id}
                            title="Click to toggle between Standard and Premium"
                            className={`px-2 py-0.5 rounded-full text-xs font-semibold capitalize transition-colors ${
                              u.user_type === "premium"
                                ? "bg-purple-600/20 text-purple-400 hover:bg-purple-600/40"
                                : "bg-blue-600/20 text-blue-400 hover:bg-blue-600/40"
                            } ${savingUserTypeId === u.id ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
                          >
                            {savingUserTypeId === u.id ? "..." : (u.user_type || "standard")}
                          </button>
                        </TableCell>
                        <TableCell className="text-gray-300">
                          {editingExpiryId === u.id ? (
                            <div className="flex min-w-[220px] flex-wrap items-center gap-1">
                              {EXPIRY_DURATIONS.map(({ months, label }) => (
                                <Button
                                  key={months}
                                  variant="outline"
                                  size="sm"
                                  className="h-7 border-gray-700 px-2 text-xs text-gray-300 hover:bg-gray-800 hover:text-white"
                                  onClick={() => saveExpiry(u.id, months)}
                                  disabled={savingExpiryId === u.id}
                                >
                                  {savingExpiryId === u.id ? "..." : label}
                                </Button>
                              ))}
                              <Button
                                variant="ghost"
                                size="sm"
                                className="text-gray-400 hover:text-white px-1"
                                onClick={() => setEditingExpiryId(null)}
                                disabled={savingExpiryId === u.id}
                              >
                                <X className="w-4 h-4" />
                              </Button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1 group">
                              <span>
                                {u.expiration_date
                                  ? new Date(u.expiration_date).toLocaleDateString("en-ZA")
                                  : "—"}
                              </span>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="opacity-0 group-hover:opacity-100 text-gray-500 hover:text-white px-1 h-auto py-0"
                                onClick={() => startEditExpiry(u.id)}
                              >
                                <Pencil className="w-3 h-3" />
                              </Button>
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={status === "active" ? "default" : "destructive"}
                            className={
                              status === "active"
                                ? "bg-green-600/20 text-green-400 hover:bg-green-600/30"
                                : "bg-red-600/20 text-red-400 hover:bg-red-600/30"
                            }
                          >
                            {status === "active" ? "Active" : "Expired"}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-gray-300">
                          {days !== null ? (
                            days > 0 ? (
                              <span className={days <= 7 ? "text-yellow-400" : "text-green-400"}>
                                {days}d
                              </span>
                            ) : (
                              <span className="text-red-400">{Math.abs(days)}d ago</span>
                            )
                          ) : (
                            "—"
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-blue-500 hover:text-blue-400 hover:bg-blue-900/20 px-2"
                              onClick={() => openPwReset(u)}
                              title="Reset password"
                            >
                              <KeyRound className="w-4 h-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-red-500 hover:text-red-400 hover:bg-red-900/20 px-2"
                              onClick={() => setDeleteTarget({ type: "single", userId: u.id, name: u.name || u.username })}
                            >
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {filteredUsers.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={9} className="text-center text-gray-500 py-8">
                        No users found
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
                </div>
              </>
            )}
          </CardContent>
        </Card>
        )}
        {/* Create User Dialog */}
        <Dialog open={createUserOpen} onOpenChange={(open) => { if (!open && !createUserLoading) { setCreateUserOpen(false); setCreateUserError(""); } }}>
          <DialogContent className="bg-gray-900 border-gray-700 text-white sm:max-w-2xl h-[90dvh] max-h-[90dvh] overflow-hidden flex flex-col">
            <DialogHeader className="shrink-0">
              <DialogTitle className="text-white flex items-center gap-2">
                <UserPlus className="w-5 h-5 text-blue-400" />
                Create New User
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-5 py-2 overflow-y-auto pr-1 flex-1 min-h-0">
              <div className="space-y-3 rounded-lg border border-gray-800 p-3 sm:p-4">
                <Label className="text-gray-300">Subscription Type *</Label>
                <div className="grid grid-cols-2 gap-2 sm:gap-3">
                  {(["standard", "premium"] as const).map((role) => (
                    <button
                      key={role}
                      type="button"
                      disabled={createUserLoading}
                      onClick={() => setCreateUserForm((f) => ({ ...f, user_type: role }))}
                      className={`rounded-lg border p-2.5 text-center text-sm font-semibold transition-colors disabled:opacity-50 ${
                        createUserForm.user_type === role
                          ? "border-green-500 bg-green-600/20 text-green-300"
                          : "bg-gray-800 border-gray-600 hover:border-gray-400 text-gray-300"
                      }`}
                    >
                      {role.charAt(0).toUpperCase() + role.slice(1)}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-3 rounded-lg border border-gray-800 p-3 sm:p-4">
                <Label className="text-gray-300">Account Details *</Label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-gray-400">Full Name</Label>
                    <Input
                      placeholder="John Doe"
                      value={createUserForm.name}
                      onChange={(e) => setCreateUserForm((f) => ({ ...f, name: e.target.value }))}
                      className="bg-gray-800 border-gray-700 text-white"
                      disabled={createUserLoading}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-gray-400">WhatsApp Number</Label>
                    <Input
                      placeholder="0812345678"
                      value={createUserForm.whatsapp}
                      onChange={(e) => setCreateUserForm((f) => ({ ...f, whatsapp: e.target.value }))}
                      className="bg-gray-800 border-gray-700 text-white"
                      disabled={createUserLoading}
                    />
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <Label className="text-gray-400">Email (username)</Label>
                    <Input
                      type="email"
                      placeholder="john@example.com"
                      value={createUserForm.email}
                      onChange={(e) => setCreateUserForm((f) => ({ ...f, email: e.target.value }))}
                      className="bg-gray-800 border-gray-700 text-white"
                      disabled={createUserLoading}
                    />
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <Label className="text-gray-400">Password <span className="text-gray-600">(leave blank to auto-generate)</span></Label>
                    <Input
                      placeholder="Auto-generated if empty"
                      value={createUserForm.password}
                      onChange={(e) => setCreateUserForm((f) => ({ ...f, password: e.target.value }))}
                      className="bg-gray-800 border-gray-700 text-white"
                      disabled={createUserLoading}
                    />
                  </div>
                </div>
              </div>
              <div className="space-y-3 rounded-lg border border-gray-800 p-3 sm:p-4">
                <Label className="text-gray-300">Plan *</Label>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
                  {([
                    { id: "trial", label: "Trial", sub: "24 hours" },
                    { id: "std-monthly", label: "1 Month", sub: "" },
                    { id: "std-3month", label: "3 Months", sub: "" },
                    { id: "std-6month", label: "6 Months", sub: "" },
                    { id: "std-yearly", label: "1 Year", sub: "" },
                  ] as const).map((plan) => (
                    <button
                      key={plan.id}
                      type="button"
                      disabled={createUserLoading}
                      onClick={() => setCreateUserForm((f) => ({ ...f, plan: plan.id }))}
                      className={`rounded-lg border p-2.5 text-center text-sm transition-colors disabled:opacity-50 ${
                        createUserForm.plan === plan.id
                          ? "border-green-500 bg-green-600/20 text-green-300"
                          : "bg-gray-800 border-gray-600 hover:border-gray-400 text-gray-300"
                      }`}
                    >
                      <div className="font-semibold">{plan.label}</div>
                      {plan.sub && <div className="text-xs opacity-70 mt-0.5">{plan.sub}</div>}
                    </button>
                  ))}
                </div>
              </div>
              {createUserError && <p className="text-red-400 text-sm">{createUserError}</p>}
            </div>
            <DialogFooter className="shrink-0 border-t border-gray-800 pt-3 bg-gray-900">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setCreateUserOpen(false)}
                disabled={createUserLoading}
              >
                Cancel
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleCreateUser}
                disabled={createUserLoading}
              >
                {createUserLoading ? "Creating..." : "Create User"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Reset Password Dialog */}
        <Dialog open={!!editingPwUser} onOpenChange={(open) => { if (!open && !savingPw) setEditingPwUser(null); }}>
          <DialogContent className="bg-gray-900 border-gray-700 text-white">
            <DialogHeader>
              <DialogTitle className="text-white">
                Reset Password — {editingPwUser?.name || editingPwUser?.username}
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-4 py-2">
              <div className="space-y-1">
                <Label className="text-gray-400">New Password</Label>
                <Input
                  type="password"
                  placeholder="Enter new password"
                  value={pwForm.password}
                  onChange={(e) => setPwForm((f) => ({ ...f, password: e.target.value }))}
                  className="bg-gray-800 border-gray-700 text-white"
                  autoFocus
                />
              </div>
              <div className="space-y-1">
                <Label className="text-gray-400">Confirm New Password</Label>
                <Input
                  type="password"
                  placeholder="Confirm new password"
                  value={pwForm.confirm}
                  onChange={(e) => setPwForm((f) => ({ ...f, confirm: e.target.value }))}
                  className="bg-gray-800 border-gray-700 text-white"
                />
              </div>
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setEditingPwUser(null)}
                disabled={savingPw}
              >
                Cancel
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={savePassword}
                disabled={savingPw || !pwForm.password || pwForm.password !== pwForm.confirm}
              >
                {savingPw ? "Saving..." : "Save"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Delete Confirmation Dialog */}
        <AlertDialog open={!!deleteTarget} onOpenChange={(open) => { if (!open && !deleting) setDeleteTarget(null); }}>
          <AlertDialogContent className="bg-gray-900 border-gray-700">
            <AlertDialogHeader>
              <AlertDialogTitle className="text-white">
                {deleteTarget?.type === "single"
                  ? `Delete "${deleteTarget.name}"?`
                  : deleteTarget?.type === "selected"
                  ? `Delete ${selectedUserIds.size} selected user${selectedUserIds.size !== 1 ? "s" : ""}?`
                  : `Delete all ${users.length} users?`}
              </AlertDialogTitle>
              <AlertDialogDescription className="text-gray-400">
                This action is permanent and cannot be undone.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel className="bg-gray-800 border-gray-700 text-white hover:bg-gray-700" disabled={deleting}>
                Cancel
              </AlertDialogCancel>
              <AlertDialogAction
                className="bg-red-600 hover:bg-red-700 text-white"
                onClick={handleDelete}
                disabled={deleting}
              >
                {deleting ? "Deleting..." : "Delete"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {/* Bulk WhatsApp Messaging */}
        <Card className="bg-gray-900 border-gray-800">
          <CardHeader>
            <CardTitle className="text-white flex items-center gap-2">
              <MessageSquare className="w-5 h-5 text-green-400" />
              Bulk WhatsApp Messages
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Target selector */}
            <div className="space-y-2">
              <label className="text-sm text-gray-400">Send to</label>
              <div className="flex flex-wrap gap-1.5">
                {(["selected", "expired", "active", "new", "all"] as const).map((value) => (
                  <button
                    key={value}
                    onClick={() => setMsgTarget(value)}
                    className={`px-3 py-1.5 text-xs rounded-md transition-colors ${
                      msgTarget === value
                        ? value === "expired"
                          ? "bg-red-600 text-white"
                          : value === "active"
                          ? "bg-green-600 text-white"
                          : value === "selected"
                          ? "bg-purple-600 text-white"
                          : value === "new"
                          ? "bg-yellow-500 text-black"
                          : "bg-blue-600 text-white"
                        : "bg-gray-800 text-gray-400 hover:bg-gray-700 border border-gray-700"
                    }`}
                  >
                    {value === "selected"
                      ? `Selected (${selectedUserIds.size})`
                      : value === "expired"
                      ? `Expired (${expiredUsers.length})`
                      : value === "active"
                      ? `Active (${activeUsers.length})`
                      : value === "new"
                      ? `New (${newUsersForMsg.length})`
                      : `All (${users.length})`}
                  </button>
                ))}
              </div>
              {msgTarget === "new" && (
                <div className="flex items-center gap-1 bg-gray-800 rounded-lg p-1 w-fit mt-1">
                  {([1, 2, 3, 7] as const).map((d) => (
                    <button
                      key={d}
                      onClick={() => setNewUsersDays(d)}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                        newUsersDays === d ? "bg-yellow-500 text-black" : "text-gray-400 hover:text-white"
                      }`}
                    >
                      {d}d
                    </button>
                  ))}
                  <span className="text-xs text-gray-500 px-1">window</span>
                </div>
              )}
            </div>

            {/* Sender email selector */}
            <div className="space-y-2">
              <label className="text-sm text-gray-400">Sender email</label>
              <div className="flex flex-wrap gap-1.5">
                {(["renew@realtv.co.za", "sales@realtv.co.za"] as const).map((value) => (
                  <button
                    key={value}
                    onClick={() => setEmailSender(value)}
                    className={`px-3 py-1.5 text-xs rounded-md transition-colors ${
                      emailSender === value
                        ? value === "sales@realtv.co.za"
                          ? "bg-purple-600 text-white"
                          : "bg-cyan-600 text-white"
                        : "bg-gray-800 text-gray-400 hover:bg-gray-700 border border-gray-700"
                    }`}
                  >
                    {value}
                  </button>
                ))}
              </div>
            </div>

            {/* Quick templates */}
            <div className="space-y-2">
              <label className="text-sm text-gray-400">Quick templates</label>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="border-gray-700 text-gray-300 hover:bg-gray-800"
                  onClick={() => {
                    setMsgText(
                      `Hi {name} 👋\n\n*⚠️ Subscription Expired*\n\nYour RealTV subscription has expired. Renew now to keep enjoying *10,000+ live channels*, movies & series!\n\nTap the link below to renew 👇\n\n— *RealTV Team* 📺`
                    );
                    setMsgLinkUrl("https://realtv.co.za/account");
                  }}
                >
                  🔄 Renewal Reminder
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="border-gray-700 text-gray-300 hover:bg-gray-800"
                  onClick={() => {
                    setMsgText(
                      `Hi {name} 👋\n\n📢 *RealTV App Update Available!*\n\nPlease update your app with the new downloader code to get the *latest features and channels*.\n\nDownload here 👇\n\n— *RealTV Team* 📺`
                    );
                    setMsgLinkUrl("https://realtv.co.za/download");
                  }}
                >
                  📲 App Update
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="border-gray-700 text-gray-300 hover:bg-gray-800"
                  onClick={() => {
                    setMsgText(`Hi {name} 👋\n\n`);
                    setMsgLinkUrl("");
                  }}
                >
                  ✏️ Custom Message
                </Button>
              </div>
            </div>

            {/* Message input */}
            <div className="space-y-2">
              <label className="text-sm text-gray-400">
                Message <span className="text-gray-600">— use {'{name}'} and {'{email}'} for personalization. Format: *bold* _italic_ ~strikethrough~</span>
              </label>
              <Textarea
                value={msgText}
                onChange={(e) => setMsgText(e.target.value)}
                placeholder="Type your message here..."
                rows={6}
                className="bg-gray-800 border-gray-700 text-white resize-none"
              />
            </div>

            {/* Link preview URL */}
            <div className="space-y-2">
              <label className="text-sm text-gray-400">
                Link URL <span className="text-gray-600">(optional — sends as a rich link preview)</span>
              </label>
              <Input
                placeholder="https://realtv.co.za/account"
                value={msgLinkUrl}
                onChange={(e) => setMsgLinkUrl(e.target.value)}
                className="bg-gray-800 border-gray-700 text-white"
              />
            </div>

            {/* Image */}
            <div className="space-y-2">
              <label className="text-sm text-gray-400 flex items-center gap-1">
                <ImagePlus className="w-4 h-4" />
                Image <span className="text-gray-600">(optional — message becomes the caption)</span>
              </label>
              <div className="flex flex-col sm:flex-row gap-2 items-start sm:items-center">
                <label className="flex items-center gap-2 px-4 py-2 bg-gray-800 border border-gray-700 rounded-md cursor-pointer hover:bg-gray-700 transition-colors text-sm text-gray-300 shrink-0">
                  <Upload className="w-4 h-4" />
                  {imageUploading ? "Uploading..." : "Upload Image"}
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleImageUpload}
                    disabled={imageUploading}
                    className="hidden"
                  />
                </label>
                <span className="text-gray-600 text-sm">or</span>
                <Input
                  placeholder="Paste image URL..."
                  value={msgImageUrl}
                  onChange={(e) => setMsgImageUrl(e.target.value)}
                  className="bg-gray-800 border-gray-700 text-white w-full sm:flex-1"
                />
                {msgImageUrl && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-red-400 hover:text-red-300 px-2"
                    onClick={() => setMsgImageUrl("")}
                  >
                    <X className="w-4 h-4" />
                  </Button>
                )}
              </div>
              {msgImageUrl && (
                <div className="mt-2 rounded-lg overflow-hidden border border-gray-700 w-fit">
                  <img
                    src={msgImageUrl}
                    alt="Preview"
                    className="max-h-32 object-contain"
                    onError={(e) => (e.currentTarget.style.display = "none")}
                  />
                </div>
              )}
            </div>

            {/* Delivery tracking snapshot */}
            <div className="rounded-lg border border-gray-700 bg-gray-800/40 p-3 space-y-2">
              <div className="flex items-start gap-2 text-sm text-gray-300">
                <History className="w-4 h-4 text-green-400 mt-0.5 shrink-0" />
                <span>
                  <strong className="text-white">{waWillReceiveCount}</strong> will receive
                  {waSkipReceived && waAlreadyReceivedCount > 0 && (
                    <> · ⏭️ {waAlreadyReceivedCount} already received this message (skipped)</>
                  )}
                  {waPlan.noPhone > 0 && <> · 🚫 {waPlan.noPhone} without a phone number</>}
                  {waPlan.duplicatePhone > 0 && <> · 👥 {waPlan.duplicatePhone} duplicate phone</>}
                </span>
              </div>
              <label className="flex items-start gap-2 cursor-pointer">
                <Checkbox
                  checked={waSkipReceived}
                  onCheckedChange={(checked) => setWaSkipReceived(checked === true)}
                  className="mt-0.5 border-gray-600"
                />
                <span className="text-xs text-gray-400 cursor-pointer" onClick={() => setWaSkipReceived((v) => !v)}>
                  Skip people who already received this exact message (recommended)
                  {waCampaign && waCampaign.received.length > 0 && (
                    <> — tracked here: <span className="text-gray-300">{waCampaign.received.length} received</span>, {waNotReceivedCount} not yet</>
                  )}
                </span>
              </label>
              <p className="text-[11px] text-gray-500">
                Delivery tracking is stored in this browser only. Identical text + link + image = the same message, so re-sending skips everyone who already got it.
              </p>
            </div>

            {/* Send controls & progress */}
            <div className="space-y-3 pt-2">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={sendBulkMessage}
                  disabled={msgSending || !msgText.trim() || waWillReceiveCount === 0}
                >
                  <Send className="w-4 h-4 mr-2" />
                  {msgSending ? "Sending..." : `Send to ${waWillReceiveCount}`}
                </Button>
                {msgSending && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={stopWaSend}
                    className="border-red-800 text-red-400 hover:bg-red-950 hover:text-red-300"
                  >
                    <Square className="w-3.5 h-3.5 mr-2" />
                    Stop
                  </Button>
                )}
                {!msgSending && waCampaign && waNotReceivedCount > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={resendUnreceived}
                    className="border-green-800 text-green-400 hover:bg-green-950 hover:text-green-300"
                  >
                    <RotateCcw className="w-4 h-4 mr-2" />
                    Resend to not-received ({waNotReceivedCount})
                  </Button>
                )}
              </div>

              {waProgress && (
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs text-gray-400">
                    <span>
                      Batch {waProgress.batch} of {waProgress.totalBatches} · {waProgress.sent} sent
                      {waProgress.failed > 0 && ` · ${waProgress.failed} failed`}
                    </span>
                    <span>{Math.round(((waProgress.batch - 1) / waProgress.totalBatches) * 100)}%</span>
                  </div>
                  <Progress value={((waProgress.batch - 1) / waProgress.totalBatches) * 100} className="h-2 bg-gray-800" />
                </div>
              )}

              {msgResult && (msgResult.errorMsg && msgResult.sent === 0 && msgResult.failed === 0 ? (
                <div className="text-sm text-red-400">Failed: {msgResult.errorMsg}</div>
              ) : (
                <div className="text-sm space-y-1">
                  <span className="text-gray-300">
                    ✅ {msgResult.sent} sent
                    {msgResult.failed > 0 && <>, ❌ {msgResult.failed} failed</>}
                    {(msgResult.skippedAlreadyReceived ?? 0) > 0 && <>, ⏭️ {msgResult.skippedAlreadyReceived} skipped (already received)</>}
                    {msgResult.skippedNoPhone > 0 && <>, 🚫 {msgResult.skippedNoPhone} skipped (no phone)</>}
                  </span>
                  {msgResult.errorMsg && (
                    <div className="text-red-400 text-xs">
                      Error: {msgResult.errorMsg} — {msgResult.notReceived ?? 0} still haven't received this message. Use "Resend to not-received".
                    </div>
                  )}
                  {!msgResult.errorMsg && msgResult.stopped && (
                    <div className="text-yellow-400 text-xs">
                      Stopped early — {msgResult.notReceived ?? 0} still haven't received this message. Use "Resend to not-received".
                    </div>
                  )}
                  {msgResult.failedList && msgResult.failedList.length > 0 && (
                    <div className="text-red-400 text-xs mt-1 space-y-0.5">
                      {msgResult.failedList.map((f, i) => <div key={i}>{f.name}: {f.error}</div>)}
                    </div>
                  )}
                </div>
              ))}

              {/* Tracked messages (this browser) */}
              {waCampaigns.length > 0 && (
                <div className="pt-3 border-t border-gray-800 space-y-2">
                  <button
                    onClick={() => setWaTrackedOpen((v) => !v)}
                    className="flex items-center gap-2 text-sm text-gray-400 hover:text-white"
                  >
                    <History className="w-4 h-4" />
                    Tracked messages (this browser) ({waCampaigns.length})
                    <span className="text-gray-600">{waTrackedOpen ? "▲" : "▼"}</span>
                  </button>
                  {waTrackedOpen && (
                    <div className="space-y-2">
                      {waCampaigns.map((c) => {
                        const receivedCount = c.received.length;
                        const failedCount = Object.keys(c.failed).length;
                        const unreceived = notReceivedIds(c).length;
                        const isCurrent = waCampaign?.fp === c.fp;
                        return (
                          <div
                            key={c.fp}
                            className={`rounded-lg border p-2.5 text-xs space-y-1 ${isCurrent ? "border-green-800 bg-gray-800/60" : "border-gray-800 bg-gray-900"}`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="text-gray-300 truncate">{c.label || "(empty message)"}</div>
                                <div className="text-gray-500">
                                  {new Date(c.updatedAt).toLocaleString()} · {c.target}
                                  {isCurrent && <span className="text-green-400"> · composing now</span>}
                                </div>
                              </div>
                              <div className="flex gap-1 shrink-0">
                                {unreceived > 0 && !msgSending && (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-7 px-2 text-xs text-green-400 hover:text-green-300"
                                    onClick={() => {
                                      setWaCampaign(c);
                                      void runWaSend(notReceivedIds(c), c, { noPhone: 0, duplicatePhone: 0, alreadyReceived: 0 });
                                    }}
                                  >
                                    <RotateCcw className="w-3.5 h-3.5 mr-1" />
                                    Resend ({unreceived})
                                  </Button>
                                )}
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 px-2 text-xs text-gray-400 hover:text-white"
                                  onClick={() => {
                                    setMsgText(c.message);
                                    setMsgLinkUrl(c.linkUrl);
                                    setMsgImageUrl(c.imageUrl);
                                  }}
                                >
                                  Load
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 px-2 text-red-400 hover:text-red-300"
                                  onClick={() => removeTrackedCampaign(c.fp)}
                                  aria-label="Forget this tracked message"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </Button>
                              </div>
                            </div>
                            <div className="text-gray-400">
                              ✅ {receivedCount} received · ❌ {failedCount} failed · ⏳ {unreceived} not received (of {c.targeted.length})
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Bulk Email Messaging */}
        <Card className="bg-gray-900 border-gray-800">
          <CardHeader>
            <CardTitle className="text-white flex items-center gap-2">
              <Mail className="w-5 h-5 text-red-400" />
              Bulk Email Messages
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Target selector */}
            <div className="space-y-2">
              <label className="text-sm text-gray-400">Send to</label>
              <div className="flex flex-wrap gap-1.5">
                {(["selected", "expired", "active", "all"] as const).map((value) => (
                  <button
                    key={value}
                    onClick={() => setEmailTarget(value)}
                    className={`px-3 py-1.5 text-xs rounded-md transition-colors ${
                      emailTarget === value
                        ? value === "expired"
                          ? "bg-red-600 text-white"
                          : value === "active"
                          ? "bg-green-600 text-white"
                          : value === "selected"
                          ? "bg-purple-600 text-white"
                          : "bg-blue-600 text-white"
                        : "bg-gray-800 text-gray-400 hover:bg-gray-700 border border-gray-700"
                    }`}
                  >
                    {value === "selected"
                      ? `Selected (${selectedUserIds.size})`
                      : value === "expired"
                      ? `Expired (${expiredUsers.length})`
                      : value === "active"
                      ? `Active (${activeUsers.length})`
                      : `All (${users.length})`}
                  </button>
                ))}
              </div>
            </div>

            {/* Quick templates */}
            <div className="space-y-2">
              <label className="text-sm text-gray-400">Quick templates</label>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="border-gray-700 text-gray-300 hover:bg-gray-800"
                  onClick={() => {
                    setEmailSubject("⏰ Your RealTV subscription is expiring soon");
                    setEmailHtml(`<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="background:#0b0e14;font-family:'Space Grotesk',Arial,sans-serif;padding:24px;margin:0">
<div style="max-width:600px;margin:0 auto;background:#141820;border-radius:12px;border:1px solid #1e2330;overflow:hidden">
<div style="background:linear-gradient(135deg,#14b8a6,#22c55e,#3b82f6);padding:32px 40px;text-align:center">
<img src="https://real-tv-iota.vercel.app/realtv-logo.png" width="130" alt="RealTV" style="display:block;margin:0 auto"/>
<p style="color:rgba(255,255,255,0.8);font-size:12px;margin:8px 0 0;letter-spacing:2px;text-transform:uppercase">Premium IPTV Service</p>
</div>
<div style="padding:32px 40px">
<h1 style="color:#14b8a6;font-size:22px;text-align:center;margin:0 0 20px">⚠️ Subscription Notice</h1>
<p style="color:#a0aec0;font-size:15px;line-height:1.7;margin:0 0 16px">Hi {name},</p>
<p style="color:#a0aec0;font-size:15px;line-height:1.7;margin:0 0 16px"><strong>EDIT THIS TEXT</strong> — choose one below:</p>
<p style="color:#a0aec0;font-size:15px;line-height:1.7;margin:0 0 16px"><strong>For expired users:</strong> Your RealTV subscription has <strong>expired</strong>. You've lost access to <strong>10,000+ live channels</strong>, movies, and series. Renew now to reactivate!</p>
<p style="color:#a0aec0;font-size:15px;line-height:1.7;margin:0 0 16px"><strong>For users about to expire:</strong> Your RealTV subscription is expiring <strong>in {days} day(s)</strong>. Don't miss out on your favorite content!</p>
<div style="background:#0b0e14;border-radius:8px;padding:16px 20px;margin:20px 0;border:1px solid #1e2330">
<p style="color:#718096;font-size:13px;margin:0 0 4px">Account</p>
<p style="color:#fff;font-size:14px;font-weight:600;margin:0 0 12px">{email}</p>
<p style="color:#718096;font-size:13px;margin:0 0 4px">Plan</p>
<p style="color:#fff;font-size:14px;font-weight:600;margin:0">Standard</p>
</div>
<div style="text-align:center;margin:28px 0">
<a href="https://wa.me/27769681973?text=Hi.%20I%27d%20like%20to%20renew%20my%20subscription." style="background:#25D366;border-radius:8px;color:#fff;font-size:16px;font-weight:600;text-decoration:none;display:inline-block;padding:14px 32px">Renew on WhatsApp</a>
</div>
<p style="color:#a0aec0;font-size:15px;line-height:1.7;margin:0 0 16px">Tap the button above to renew via WhatsApp.</p>
<p style="color:#a0aec0;font-size:15px;line-height:1.7;margin:0 0 16px">Or WhatsApp us directly on <strong>27769681973</strong> if the button doesn't work.</p>
<p style="color:#a0aec0;font-size:15px;line-height:1.7;margin:0 0 16px">Best regards,<br><strong>The RealTV Team</strong> 📺</p>
</div>
<div style="padding:20px 40px;text-align:center;border-top:1px solid #1e2330">
<p style="color:#4a5568;font-size:12px;margin:0">RealTV • South Africa<br><a href="https://realtv.co.za" style="color:#14b8a6;text-decoration:underline">realtv.co.za</a></p>
</div>
</div>
</body>
</html>`);
                  }}
                >
                  🔄 Renewal Reminder
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="border-gray-700 text-gray-300 hover:bg-gray-800"
                  onClick={() => {
                    setEmailSubject("🎉 Special Offer from RealTV");
                    setEmailHtml(`<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="background:#0b0e14;font-family:'Space Grotesk',Arial,sans-serif;padding:24px;margin:0">
<div style="max-width:600px;margin:0 auto;background:#141820;border-radius:12px;border:1px solid #1e2330;overflow:hidden">
<div style="background:linear-gradient(135deg,#14b8a6,#22c55e,#3b82f6);padding:32px 40px;text-align:center">
<img src="https://real-tv-iota.vercel.app/realtv-logo.png" width="130" alt="RealTV" style="display:block;margin:0 auto"/>
<p style="color:rgba(255,255,255,0.8);font-size:12px;margin:8px 0 0;letter-spacing:2px;text-transform:uppercase">Premium IPTV Service</p>
</div>
<div style="padding:32px 40px">
<h1 style="color:#14b8a6;font-size:22px;text-align:center;margin:0 0 20px">🎉 Special Offer</h1>
<p style="color:#a0aec0;font-size:15px;line-height:1.7;margin:0 0 16px">Hi {name},</p>
<p style="color:#a0aec0;font-size:15px;line-height:1.7;margin:0 0 16px">Get the <strong>1 month subscription</strong> for only <strong>R99</strong>! Or go for the <strong>3 month subscription</strong> at just <strong>R249</strong>!</p>
<p style="color:#a0aec0;font-size:15px;line-height:1.7;margin:0 0 16px">Enjoy <strong>10,000+ live channels</strong>, the latest movies, and exclusive series at unbeatable prices.</p>
<div style="text-align:center;margin:28px 0">
<a href="https://wa.me/27769681973?text=Hi!%20I'd%20like%20to%20get%20the%20offer%20of%201%20month%20subscription%20for%20R99." style="background:#14b8a6;border-radius:8px;color:#fff;font-size:16px;font-weight:600;text-decoration:none;display:inline-block;padding:14px 32px">Get Offer</a>
</div>
<p style="color:#a0aec0;font-size:15px;line-height:1.7;margin:0 0 16px">Questions? WhatsApp us on <a href="https://wa.me/27769681973?text=Hi!%20I'm%20interested%20in%20RealTV." style="color:#14b8a6;text-decoration:underline">27769681973</a> or reply to this email.</p>
<p style="color:#a0aec0;font-size:15px;line-height:1.7;margin:0 0 16px">Best regards,<br><strong>The RealTV Team</strong> 📺</p>
</div>
<div style="padding:20px 40px;text-align:center;border-top:1px solid #1e2330">
<p style="color:#4a5568;font-size:12px;margin:0">RealTV • South Africa<br><a href="https://realtv.co.za" style="color:#14b8a6;text-decoration:underline">realtv.co.za</a></p>
<p style="color:#3a4460;font-size:11px;margin-top:12px">If you'd prefer not to receive marketing emails, simply reply "unsubscribe".</p>
</div>
</div>
</body>
</html>`);
                  }}
                >
                  🎉 Marketing
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="border-gray-700 text-gray-300 hover:bg-gray-800"
                  onClick={() => {
                    setEmailSubject("");
                    setEmailHtml("");
                  }}
                >
                  ✏️ Custom
                </Button>
              </div>
            </div>

            {/* Subject line */}
            <div className="space-y-2">
              <label className="text-sm text-gray-400">Subject line</label>
              <Input
                placeholder="Enter email subject..."
                value={emailSubject}
                onChange={(e) => setEmailSubject(e.target.value)}
                className="bg-gray-800 border-gray-700 text-white"
              />
            </div>

            {/* HTML content */}
            <div className="space-y-2">
              <label className="text-sm text-gray-400">
                HTML Content <span className="text-gray-600">— use {'{name}'}, {'{email}'}, and {'{days}'} for personalization</span>
              </label>
              <Textarea
                value={emailHtml}
                onChange={(e) => setEmailHtml(e.target.value)}
                placeholder="<html>Your email HTML here...</html>"
                rows={10}
                className="bg-gray-800 border-gray-700 text-white resize-none font-mono text-xs"
              />
            </div>

            {/* Send button & result */}
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 pt-2">
              <Button
                variant="outline"
                size="sm"
                onClick={sendBulkEmail}
                disabled={emailSending || !emailSubject.trim()}
                className="w-full sm:w-auto"
              >
                <Send className="w-4 h-4 mr-2" />
                {emailSending ? "Sending..." : "Send Emails"}
              </Button>

              {emailResult && (
                <div className="text-sm space-y-1">
                  {emailResult.failed === -1 ? (
                    <span className="text-red-400">Failed: {emailResult.errorMsg || "Unknown error"}</span>
                  ) : (
                    <>
                      <span className="text-gray-300">
                        ✅ {emailResult.sent} sent
                        {emailResult.failed > 0 && <>, ❌ {emailResult.failed} failed</>}
                        {emailResult.skippedNoEmail > 0 && (
                          <>, ⏭️ {emailResult.skippedNoEmail} skipped (no email)</>)}
                      </span>
                      {emailResult.errors && emailResult.errors.length > 0 && (
                        <div className="text-red-400 text-xs mt-1">
                          {emailResult.errors.map((e, i) => <div key={i}>{e}</div>)}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          </CardContent>
        </Card>
        {/* Create Reseller Dialog */}
        <Dialog open={createResellerOpen} onOpenChange={(open) => { if (!open && !createResellerLoading) { setCreateResellerOpen(false); setCreateResellerError(""); } }}>
          <DialogContent className="bg-gray-900 border-gray-700 text-white sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="text-white flex items-center gap-2">
                <UserPlus className="w-5 h-5 text-purple-400" />
                Create Reseller
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label className="text-gray-400">Name</Label>
                <Input
                  placeholder="Reseller name"
                  value={createResellerForm.name}
                  onChange={(e) => setCreateResellerForm((f) => ({ ...f, name: e.target.value }))}
                  className="bg-gray-800 border-gray-700 text-white"
                  disabled={createResellerLoading}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-gray-400">Email (login)</Label>
                <Input
                  placeholder="reseller@email.com"
                  value={createResellerForm.email}
                  onChange={(e) => setCreateResellerForm((f) => ({ ...f, email: e.target.value }))}
                  className="bg-gray-800 border-gray-700 text-white"
                  disabled={createResellerLoading}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-gray-400">WhatsApp Number</Label>
                <Input
                  placeholder="0812345678"
                  value={createResellerForm.whatsapp}
                  onChange={(e) => setCreateResellerForm((f) => ({ ...f, whatsapp: e.target.value }))}
                  className="bg-gray-800 border-gray-700 text-white"
                  disabled={createResellerLoading}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-gray-400">Password</Label>
                <div className="flex gap-2">
                  <Input
                    placeholder="Password"
                    value={createResellerForm.password}
                    onChange={(e) => setCreateResellerForm((f) => ({ ...f, password: e.target.value }))}
                    className="bg-gray-800 border-gray-700 text-white"
                    disabled={createResellerLoading}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="shrink-0"
                    onClick={() => setCreateResellerForm((f) => ({ ...f, password: generatePassword() }))}
                    disabled={createResellerLoading}
                  >
                    Generate
                  </Button>
                </div>
              </div>
              {createResellerError && <p className="text-red-500 text-sm">{createResellerError}</p>}
              <p className="text-gray-500 text-xs">
                The reseller signs in at <span className="text-gray-300">/reseller</span> and extends customer accounts using their credits.
              </p>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => { setCreateResellerOpen(false); setCreateResellerError(""); }} disabled={createResellerLoading}>
                Cancel
              </Button>
              <Button className="bg-purple-600 hover:bg-purple-700 text-white" onClick={handleCreateReseller} disabled={createResellerLoading}>
                {createResellerLoading ? "Creating..." : "Create Reseller"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        {/* Grant Credits Dialog */}
        <Dialog open={!!grantTarget} onOpenChange={(open) => { if (!open && !grantLoading) { setGrantTarget(null); setGrantError(""); } }}>
          <DialogContent className="bg-gray-900 border-gray-700 text-white sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="text-white flex items-center gap-2">
                <Coins className="w-5 h-5 text-amber-400" />
                Credits — {grantTarget?.name || grantTarget?.username}
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <p className="text-sm text-gray-400">
                Current balance: <span className="text-amber-400 font-semibold">{grantTarget?.credits ?? 0} credits</span>
              </p>
              <div className="space-y-1.5">
                <Label className="text-gray-400">Amount (negative to deduct)</Label>
                <Input
                  type="number"
                  placeholder="e.g. 10 or -5"
                  value={grantForm.amount}
                  onChange={(e) => setGrantForm((f) => ({ ...f, amount: e.target.value }))}
                  className="bg-gray-800 border-gray-700 text-white"
                  disabled={grantLoading}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-gray-400">Note (optional)</Label>
                <Input
                  placeholder="e.g. Payment received"
                  value={grantForm.note}
                  onChange={(e) => setGrantForm((f) => ({ ...f, note: e.target.value }))}
                  className="bg-gray-800 border-gray-700 text-white"
                  disabled={grantLoading}
                />
              </div>
              {grantError && <p className="text-red-500 text-sm">{grantError}</p>}
              <p className="text-gray-500 text-xs">
                Plan costs: 1 month = 1 credit · 2 months = 2 · 3 months = 3 · 6 months = 5 · 1 year = 10.
              </p>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => { setGrantTarget(null); setGrantError(""); }} disabled={grantLoading}>
                Cancel
              </Button>
              <Button className="bg-green-600 hover:bg-green-700 text-white" onClick={handleGrantCredits} disabled={grantLoading}>
                {grantLoading ? "Saving..." : "Update Credits"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}

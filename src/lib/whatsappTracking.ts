// Browser-local tracking of bulk WhatsApp sends (no Supabase tables involved).
//
// Everything is kept in localStorage, so only this browser profile knows who
// already received which message. Clearing site data or switching device
// starts from an empty history.

export interface WaCampaignResult {
  userId: string;
  status: "sent" | "failed";
  error?: string;
}

export interface WaCampaign {
  /** SHA-256 of message + link + image URL — identifies "the same message" */
  fp: string;
  /** Short preview for the UI */
  label: string;
  /** The original content, so a tracked message can be loaded back into the composer */
  message: string;
  linkUrl: string;
  imageUrl: string;
  /** Audience picked when the campaign started */
  target: string;
  createdAt: string;
  updatedAt: string;
  /** User ids this message should reach */
  targeted: string[];
  /** User ids accepted into Reawap's sending queue */
  received: string[];
  /** userId -> failure reason */
  failed: Record<string, string>;
}

const STORAGE_KEY = "realtv_whatsapp_tracking";
const MAX_CAMPAIGNS = 5;

/** Stable identifier for "the same message": same text + link + image = same fingerprint. */
export async function computeFingerprint(message: string, linkUrl?: string, imageUrl?: string): Promise<string> {
  const input = [message.trim(), (linkUrl ?? "").trim(), (imageUrl ?? "").trim()].join("\n---\n");
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    // Fallback for non-secure contexts (e.g. http://LAN-IP dev) — FNV-1a
    let hash = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
      hash ^= input.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return `fnv${(hash >>> 0).toString(16)}`;
  }
}

function isCampaign(value: unknown): value is WaCampaign {
  if (!value || typeof value !== "object") return false;
  const c = value as Partial<WaCampaign>;
  return (
    typeof c.fp === "string" &&
    Array.isArray(c.targeted) &&
    Array.isArray(c.received) &&
    !!c.failed &&
    typeof c.failed === "object"
  );
}

/** Newest first. Returns [] when nothing tracked yet or storage is corrupt. */
export function loadCampaigns(): WaCampaign[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { campaigns?: unknown };
    if (!parsed || !Array.isArray(parsed.campaigns)) return [];
    return parsed.campaigns
      .filter(isCampaign)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  } catch {
    return [];
  }
}

/** Persist a campaign (newest first, capped at 5) and return the pruned list. */
export function saveCampaign(campaign: WaCampaign): WaCampaign[] {
  let campaigns = [campaign, ...loadCampaigns().filter((c) => c.fp !== campaign.fp)]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_CAMPAIGNS);
  // If the browser quota is hit, drop the oldest tracked message and retry.
  while (true) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, campaigns }));
      return campaigns;
    } catch {
      if (campaigns.length <= 1) return campaigns;
      campaigns = campaigns.slice(0, campaigns.length - 1);
    }
  }
}

export function deleteCampaign(fp: string): WaCampaign[] {
  const campaigns = loadCampaigns().filter((c) => c.fp !== fp);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, campaigns }));
  } catch {
    // Storage unavailable — the in-memory list is still returned for the UI
  }
  return campaigns;
}

export function createCampaign(
  fp: string,
  message: string,
  linkUrl: string,
  imageUrl: string,
  target: string,
  targeted: string[]
): WaCampaign {
  const now = new Date().toISOString();
  return {
    fp,
    label: message.trim().slice(0, 80),
    message,
    linkUrl,
    imageUrl,
    target,
    createdAt: now,
    updatedAt: now,
    targeted,
    received: [],
    failed: {},
  };
}

/** Merge one batch of per-recipient results into the campaign. */
export function applyResults(campaign: WaCampaign, results: WaCampaignResult[]): WaCampaign {
  const received = new Set(campaign.received);
  const failed = { ...campaign.failed };
  for (const r of results) {
    if (r.status === "sent") {
      received.add(r.userId);
      delete failed[r.userId];
    } else if (!received.has(r.userId)) {
      failed[r.userId] = r.error || "Unknown error";
    }
  }
  return { ...campaign, received: Array.from(received), failed, updatedAt: new Date().toISOString() };
}

/** Everyone this message was meant for who has not been confirmed as received. */
export function notReceivedIds(campaign: WaCampaign): string[] {
  const received = new Set(campaign.received);
  return campaign.targeted.filter((id) => !received.has(id));
}

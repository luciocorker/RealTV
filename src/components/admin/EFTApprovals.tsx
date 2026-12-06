import { useCallback, useEffect, useState } from "react";
import { CheckCircle, ExternalLink, RefreshCw, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const ANON_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_DEFAULT_KEY;

interface EFTProof {
  id: string;
  reawap_message_id: string;
  customer_whatsapp: string;
  message_text: string | null;
  storage_path: string | null;
  proofUrl: string | null;
  content_type: string | null;
  order_id: string | null;
  extracted_order_number: string | null;
  extracted_amount: number | null;
  check_status: "matched" | "mismatch" | "unreadable" | "unmatched_order";
  check_notes: string | null;
  ai_confidence: number | null;
  ai_summary: string | null;
  auto_credit_error: string | null;
  created_at: string;
  eft_orders: {
    order_number: string;
    customer_name: string;
    customer_email: string | null;
    product_name: string;
    amount: number;
    currency: string;
    status: string;
  } | null;
}

export function EFTApprovals({ adminUserId }: { adminUserId: string }) {
  const { toast } = useToast();
  const [proofs, setProofs] = useState<EFTProof[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [orderRefs, setOrderRefs] = useState<Record<string, string>>({});

  const loadProofs = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(`${SUPABASE_URL}/functions/v1/eft-admin`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${ANON_KEY}`,
          "apikey": ANON_KEY,
        },
        body: JSON.stringify({ action: "list", adminUserId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load payment proofs");
      setProofs(data.proofs ?? []);
    } catch (error) {
      toast({ title: "Could not load EFT proofs", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally {
      setLoading(false);
    }
  }, [adminUserId, toast]);

  useEffect(() => { void loadProofs(); }, [loadProofs]);

  const review = async (proof: EFTProof, action: "approve" | "reject") => {
    if (action === "approve" && !window.confirm(`Approve order ${proof.eft_orders?.order_number ?? "without a linked order"} and extend the customer's subscription?`)) return;
    if (action === "reject" && !window.confirm("Reject this proof of payment?")) return;
    setBusyId(proof.id);
    try {
      const response = await fetch(`${SUPABASE_URL}/functions/v1/eft-admin`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${ANON_KEY}`,
          "apikey": ANON_KEY,
        },
        body: JSON.stringify({ action, adminUserId, proofId: proof.id }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Review action failed");
      toast({ title: action === "approve" ? "Payment approved" : "Proof rejected", description: action === "approve" ? "The subscription extension was processed." : "The proof was marked as rejected." });
      await loadProofs();
    } catch (error) {
      toast({ title: "Could not process review", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally {
      setBusyId(null);
    }
  };

  const linkOrder = async (proof: EFTProof) => {
    const orderNumber = (orderRefs[proof.id] ?? proof.extracted_order_number ?? "").trim();
    if (!orderNumber) return;
    setBusyId(proof.id);
    try {
      const response = await fetch(`${SUPABASE_URL}/functions/v1/eft-admin`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${ANON_KEY}`, "apikey": ANON_KEY },
        body: JSON.stringify({ action: "link", adminUserId, proofId: proof.id, orderNumber }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not link the order");
      toast({ title: "Order linked", description: "Check the proof details before approving this subscription extension." });
      await loadProofs();
    } catch (error) {
      toast({ title: "Could not link order", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card className="bg-gray-900 border-gray-800">
      <CardHeader className="flex flex-row items-center justify-between gap-3">
        <div>
          <CardTitle className="text-white">EFT proof exceptions</CardTitle>
          <p className="text-gray-400 text-sm mt-1">Exact AI matches extend automatically. Review unclear or mismatched proofs here.</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void loadProofs()} disabled={loading}>
          <RefreshCw className={`w-4 h-4 mr-2 ${loading ? "animate-spin" : ""}`} /> Refresh
        </Button>
      </CardHeader>
      <CardContent>
        {loading ? <p className="text-gray-400 py-8 text-center">Loading proofs...</p> : proofs.length === 0 ? (
          <p className="text-gray-500 py-8 text-center">No EFT proofs are waiting for approval.</p>
        ) : (
          <div className="space-y-4">
            {proofs.map((proof) => {
              const order = proof.eft_orders;
              return (
                <div key={proof.id} className="rounded-lg border border-gray-800 bg-gray-950/50 p-4 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-white font-semibold">{order?.customer_name || proof.customer_whatsapp}</p>
                      <p className="text-gray-400 text-sm">{proof.customer_whatsapp} · {new Date(proof.created_at).toLocaleString()}</p>
                    </div>
                    <Badge variant="outline" className={proof.check_status === "matched" ? "border-green-700 text-green-300" : "border-amber-700 text-amber-300"}>
                      {proof.check_status.replaceAll("_", " ")}
                    </Badge>
                  </div>

                  <div className="grid sm:grid-cols-2 gap-3 text-sm">
                    <div className="rounded bg-gray-900 p-3">
                      <p className="text-gray-500">Order</p>
                      <p className="text-white">{order?.order_number || proof.extracted_order_number || "No linked order"}</p>
                      <p className="text-gray-400">{order?.product_name || "Unknown product"} · {order ? `${order.currency} ${Number(order.amount).toFixed(2)}` : "Expected amount unavailable"}</p>
                    </div>
                    <div className="rounded bg-gray-900 p-3">
                      <p className="text-gray-500">Read from proof</p>
                      <p className="text-white">Reference: {proof.extracted_order_number || "Not detected"}</p>
                      <p className="text-gray-400">Amount: {proof.extracted_amount != null ? `R${Number(proof.extracted_amount).toFixed(2)}` : "Not detected"}</p>
                    </div>
                  </div>

                  {proof.message_text && <p className="text-gray-300 text-sm whitespace-pre-wrap">Message: {proof.message_text}</p>}
                  {proof.ai_summary && <p className="text-gray-400 text-sm">AI read confidence: {Math.round(Number(proof.ai_confidence ?? 0) * 100)}% · {proof.ai_summary}</p>}
                  {proof.auto_credit_error && <p className="text-red-300 text-sm">Automatic extension status: {proof.auto_credit_error}</p>}
                  {proof.check_notes && <p className="text-amber-300 text-sm">Review note: {proof.check_notes}</p>}
                  {proof.proofUrl && (
                    proof.content_type?.startsWith("image/") ? (
                      <a href={proof.proofUrl} target="_blank" rel="noreferrer" className="block">
                        <img src={proof.proofUrl} alt="Payment proof" className="max-h-96 rounded border border-gray-700 object-contain" />
                      </a>
                    ) : (
                      <a href={proof.proofUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 text-blue-300 hover:text-blue-200">
                        Open proof document <ExternalLink className="w-4 h-4" />
                      </a>
                    )
                  )}

                  {!order && (
                    <div className="flex flex-wrap gap-2">
                      <Input
                        placeholder="Order reference"
                        value={orderRefs[proof.id] ?? proof.extracted_order_number ?? ""}
                        onChange={(event) => setOrderRefs((previous) => ({ ...previous, [proof.id]: event.target.value }))}
                        className="max-w-xs bg-gray-900 border-gray-700 text-white"
                      />
                      <Button variant="outline" onClick={() => void linkOrder(proof)} disabled={busyId === proof.id}>
                        Link order
                      </Button>
                    </div>
                  )}

                  <div className="flex flex-wrap justify-end gap-2">
                    <Button variant="outline" onClick={() => void review(proof, "reject")} disabled={busyId === proof.id}>
                      <XCircle className="w-4 h-4 mr-2" /> Reject
                    </Button>
                    <Button onClick={() => void review(proof, "approve")} disabled={busyId === proof.id || !order} className="bg-green-700 hover:bg-green-600">
                      <CheckCircle className="w-4 h-4 mr-2" /> Approve and extend
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

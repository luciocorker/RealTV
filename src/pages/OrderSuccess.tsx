import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Loader2, AlertCircle, Clock } from "lucide-react";
import { Button } from "@/components/ui/button";

interface OrderDetails {
  reference: string;
  productName: string;
  price: string;
  fullName: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  postalCode: string;
  paxiPoint?: string;
  subscriptions?: string[];
  tvBoxes?: string[];
  standardSubPlanIds?: string[];
  hasTVBox?: boolean;
  hasSubscription?: boolean;
  timestamp: number;
}

export default function OrderSuccess() {
  const navigate = useNavigate();
  const [orderDetails, setOrderDetails] = useState<OrderDetails | null>(null);
  const [status, setStatus] = useState<"loading" | "pending" | "error" | "no-order">("loading");
  const [errorMessage, setErrorMessage] = useState("");

  useEffect(() => {
    const processOrder = async () => {
      // Get order details from localStorage
      const storedOrder = localStorage.getItem("pendingTVBoxOrder");
      
      if (!storedOrder) {
        setStatus("no-order");
        return;
      }

      let order: OrderDetails;
      try {
        order = JSON.parse(storedOrder);
      } catch {
        localStorage.removeItem("pendingTVBoxOrder");
        setStatus("no-order");
        return;
      }
      setOrderDetails(order);

      // Only process if order is less than 1 hour old
      const isRecent = Date.now() - order.timestamp < 60 * 60 * 1000;
      
      if (!isRecent) {
        setStatus("error");
        setErrorMessage("Order has expired. Please try again.");
        localStorage.removeItem("pendingTVBoxOrder");
        return;
      }

      // A browser redirect is not proof of payment. EFT orders are processed by
      // the signed Reawap proof workflow, which performs the server-side update.
      localStorage.removeItem("pendingTVBoxOrder");
      setStatus("pending");
    };

    processOrder();
  }, []);

  if (status === "loading") {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center">
          <Loader2 className="h-8 w-8 animate-spin mx-auto mb-4 text-primary" />
          <p className="text-muted-foreground">Loading order details...</p>
        </div>
      </div>
    );
  }

  if (status === "no-order") {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center px-4">
        <div className="max-w-md w-full text-center">
          <AlertCircle className="h-16 w-16 text-yellow-500 mx-auto mb-4" />
          <h1 className="text-2xl font-bold text-foreground mb-4">No Order Found</h1>
          <p className="text-muted-foreground mb-6">
            We couldn't find any pending orders. If you just made a payment, please contact support.
          </p>
          <Button onClick={() => navigate("/")} size="lg" className="w-full">
            Back to Home
          </Button>
        </div>
      </div>
    );
  }

  if (status === "error") {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center px-4">
        <div className="max-w-md w-full text-center">
          <AlertCircle className="h-16 w-16 text-red-500 mx-auto mb-4" />
          <h1 className="text-2xl font-bold text-foreground mb-4">Something Went Wrong</h1>
          <p className="text-muted-foreground mb-6">{errorMessage}</p>
          <Button onClick={() => navigate("/")} size="lg" className="w-full">
            Back to Home
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background flex items-center justify-center px-4">
      <div className="max-w-md w-full text-center">
        <div className="mb-6">
          <Clock className="h-20 w-20 text-yellow-500 mx-auto" />
        </div>
        
        <h1 className="text-3xl font-bold text-foreground mb-4">
          Payment Proof Pending
        </h1>
        
        <p className="text-muted-foreground mb-6">
          Thank you for your order, {orderDetails?.fullName}. A redirect does not confirm an EFT. Send your proof of payment with the exact order reference so it can be checked.
        </p>

        {orderDetails?.reference && <p className="text-sm text-muted-foreground mb-6">Order reference: <strong className="text-foreground">{orderDetails.reference}</strong></p>}

        {orderDetails?.hasSubscription && (
          <div className="bg-card rounded-lg p-4 mb-4 text-left border border-border">
            <p className="text-sm text-muted-foreground mb-1">Subscription:</p>
            <p className="text-foreground font-semibold">{orderDetails.subscriptions?.join(", ")}</p>
            <p className="text-sm text-yellow-500 mt-1">Your subscription is not activated until payment proof is matched.</p>
          </div>
        )}

        {orderDetails?.hasTVBox && (
          <>
            <div className="bg-card rounded-lg p-4 mb-4 text-left border border-border">
              <p className="text-sm text-muted-foreground mb-1">TV Box:</p>
              <p className="text-foreground font-semibold">{orderDetails.tvBoxes?.join(", ")}</p>
            </div>
            <div className="bg-card rounded-lg p-4 mb-4 text-left border border-border">
              <p className="text-sm text-muted-foreground mb-1">Paxi Collection Point:</p>
              <p className="text-foreground">{orderDetails?.paxiPoint || orderDetails?.address}</p>
            </div>
          </>
        )}

        <p className="text-sm text-muted-foreground mb-6">When the payment reference and amount match your order, subscription days are added automatically. This document check does not confirm that the bank has settled the transfer.</p>

        <Button onClick={() => navigate("/")} size="lg" className="w-full">
          Back to Home
        </Button>
      </div>
    </div>
  );
}

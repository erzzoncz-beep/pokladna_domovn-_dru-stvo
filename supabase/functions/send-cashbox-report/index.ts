import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const APP_ORIGIN = "https://erzzoncz-beep.github.io";
const corsHeaders = {
  "Access-Control-Allow-Origin": APP_ORIGIN,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char] ?? char);
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return response({ error: "Method not allowed" }, 405);
  if (request.headers.get("origin") !== APP_ORIGIN) return response({ error: "Origin not allowed" }, 403);

  const authorization = request.headers.get("Authorization");
  if (!authorization) return response({ error: "Přihlášení správce vypršelo." }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const publishableKey = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  const resendApiKey = Deno.env.get("RESEND_API_KEY");
  const fromEmail = Deno.env.get("REPORT_FROM_EMAIL");
  if (!supabaseUrl || !publishableKey) return response({ error: "Funkce nemá nastavené Supabase proměnné." }, 500);
  if (!resendApiKey || !fromEmail) return response({ error: "E-mailová služba ještě není nakonfigurovaná. Je potřeba nastavit RESEND_API_KEY a REPORT_FROM_EMAIL." }, 503);

  const supabase = createClient(supabaseUrl, publishableKey, {
    global: { headers: { Authorization: authorization } },
  });
  const { data: userData, error: userError } = await supabase.auth.getUser();
  const user = userData?.user;
  if (userError || !user) return response({ error: "Přihlášení správce není platné." }, 401);

  const { data: cashbox, error: cashboxError } = await supabase
    .from("cashboxes").select("owner_id").eq("id", 1).maybeSingle();
  if (cashboxError || !cashbox || cashbox.owner_id !== user.id) {
    return response({ error: "Odesílání e-mailu je povoleno pouze správci pokladny." }, 403);
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return response({ error: "Neplatný požadavek." }, 400);
  }
  const to = String(body.to ?? "").trim();
  const subject = String(body.subject ?? "").trim();
  const message = String(body.message ?? "").trim();
  const pdfBase64 = String(body.pdfBase64 ?? "");
  const filename = String(body.filename ?? "pokladna-prehled.pdf").replace(/[^a-zA-Z0-9._-]/g, "_");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return response({ error: "Zadejte platnou e-mailovou adresu." }, 400);
  if (!subject || subject.length > 180) return response({ error: "Předmět je prázdný nebo příliš dlouhý." }, 400);
  if (message.length > 10000) return response({ error: "Zpráva je příliš dlouhá." }, 400);
  if (!pdfBase64 || pdfBase64.length > 11_000_000 || !/^[A-Za-z0-9+/=]+$/.test(pdfBase64)) {
    return response({ error: "PDF je prázdné nebo příliš velké pro odeslání." }, 400);
  }

  const html = "<div style=\"font-family:Arial,sans-serif;white-space:pre-wrap\">" +
    escapeHtml(message || "V příloze zasílám pokladní přehled.") + "</div>";
  const emailResponse = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${resendApiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: fromEmail,
      to: [to],
      subject,
      text: message || "V příloze zasílám pokladní přehled.",
      html,
      reply_to: user.email,
      attachments: [{ filename, content: pdfBase64, content_type: "application/pdf" }],
    }),
  });
  const result = await emailResponse.json().catch(() => ({}));
  if (!emailResponse.ok) {
    return response({ error: "E-mailová služba odmítla zprávu.", details: result?.message ?? result?.name ?? `HTTP ${emailResponse.status}` }, 502);
  }
  return response({ success: true, id: result?.id ?? null });
});

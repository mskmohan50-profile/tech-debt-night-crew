export async function postSummary({ webhookUrl, text, fetchFn = fetch }) {
  if (!webhookUrl || webhookUrl === "") return { skipped: true };
  try {
    const response = await fetchFn(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, content: text })
    });
    if (!response.ok) {
      return { skipped: false, error: `webhook replied HTTP ${response.status}` };
    }
    return { skipped: false };
  } catch (error) {
    return { skipped: false, error: String(error?.message ?? error) };
  }
}

export class SonarError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "SonarError";
    this.status = status;
  }
}

export function issuesUrl(host, componentKey, pageSize) {
  const params = new URLSearchParams({
    componentKeys: componentKey,
    resolved: "false",
    ps: String(pageSize ?? 100)
  });
  return `${host.replace(/\/$/, "")}/api/issues/search?${params.toString()}`;
}

export async function fetchOpenIssues({ host, token, componentKey, pageSize = 100, fetchFn = fetch }) {
  const response = await fetchFn(issuesUrl(host, componentKey, pageSize), {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!response.ok) {
    throw new SonarError(`issues/search failed with HTTP ${response.status}`, response.status);
  }
  const body = await response.json();
  const issues = Array.isArray(body.issues) ? body.issues : [];
  return issues.map((issue) => ({
    key: issue.key,
    rule: issue.rule,
    component: issue.component,
    file: issue.component ?? "",
    line: issue.line ?? 0,
    message: issue.message ?? "",
    severity: issue.severity ?? "",
    type: issue.type ?? ""
  }));
}

export function projectStatusUrl(host, projectKey, pullRequest) {
  const params = new URLSearchParams({ projectKey });
  if (pullRequest !== undefined && pullRequest !== null) {
    params.set("pullRequest", String(pullRequest));
  }
  return `${host.replace(/\/$/, "")}/api/qualitygates/project_status?${params.toString()}`;
}

export async function pollProjectStatus({ host, token, projectKey, pullRequest, fetchFn = fetch, pollMs = 15000, maxMs = 900000 }) {
  const deadline = Date.now() + maxMs;
  let last;
  for (;;) {
    const response = await fetchFn(projectStatusUrl(host, projectKey, pullRequest), {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!response.ok) {
      throw new SonarError(`project_status failed with HTTP ${response.status}`, response.status);
    }
    const body = await response.json();
    last = body.projectStatus ?? {};
    const status = last.status;
    if (status !== "PENDING" && status !== undefined) return { status, conditions: last.conditions ?? [], ignoredConditions: last.ignoredConditions ?? [] };
    if (Date.now() >= deadline) {
      return { status: "TIMEOUT", conditions: last.conditions ?? [], ignoredConditions: last.ignoredConditions ?? [] };
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, pollMs));
  }
}

export function gateFailures(result) {
  const failed = (result.conditions ?? []).filter((condition) => condition.status === "ERROR");
  return failed.map((condition) => `${condition.metricKey ?? "metric"}: ${condition.status ?? "ERROR"}`).join("; ") || "quality gate failed";
}

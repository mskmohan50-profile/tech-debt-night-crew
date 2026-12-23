export class GitHubError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "GitHubError";
    this.status = status;
  }
}

function api(owner, repo) {
  return `https://api.github.com/repos/${owner}/${repo}`;
}

function headers(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json"
  };
}

async function guard(response, action) {
  if (!response.ok) {
    throw new GitHubError(`${action} failed with HTTP ${response.status}`, response.status);
  }
  return response.json();
}

export async function findOpenPrForBranch({ owner, repo, branch, token, fetchFn = fetch }) {
  const url = `${api(owner, repo)}/pulls?head=${encodeURIComponent(`${owner}:${branch}`)}&state=open`;
  const response = await fetchFn(url, { headers: headers(token) });
  const pulls = await guard(response, "list pulls");
  const match = pulls.find((pull) => pull.head.ref === branch);
  return match ? { number: match.number, url: match.html_url, draft: match.draft === true } : null;
}

export async function createDraftPr({ owner, repo, branch, title, body, token, fetchFn = fetch }) {
  const response = await fetchFn(`${api(owner, repo)}/pulls`, {
    method: "POST",
    headers: headers(token),
    body: JSON.stringify({ title, body, head: branch, base: "main", draft: true })
  });
  const pull = await guard(response, "create pull request");
  return { number: pull.number, url: pull.html_url };
}

export async function markReady({ owner, repo, number, token, fetchFn = fetch }) {
  const response = await fetchFn(`${api(owner, repo)}/pulls/${number}`, {
    method: "PATCH",
    headers: headers(token),
    body: JSON.stringify({ draft: false })
  });
  await guard(response, "mark ready");
}

export async function addLabel({ owner, repo, number, label, token, fetchFn = fetch }) {
  const response = await fetchFn(`${api(owner, repo)}/issues/${number}/labels`, {
    method: "POST",
    headers: headers(token),
    body: JSON.stringify({ labels: [label] })
  });
  await guard(response, "add label");
}

export async function closePr({ owner, repo, number, token, fetchFn = fetch }) {
  const response = await fetchFn(`${api(owner, repo)}/pulls/${number}`, {
    method: "PATCH",
    headers: headers(token),
    body: JSON.stringify({ state: "closed" })
  });
  await guard(response, "close pull request");
}

export async function deleteBranchRef({ owner, repo, branch, token, fetchFn = fetch }) {
  const response = await fetchFn(`${api(owner, repo)}/git/refs/heads/${encodeURIComponent(branch)}`, {
    method: "DELETE",
    headers: headers(token)
  });
  if (!response.ok && response.status !== 422) {
    throw new GitHubError(`delete ref failed with HTTP ${response.status}`, response.status);
  }
}

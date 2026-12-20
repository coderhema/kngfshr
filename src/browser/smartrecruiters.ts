/**
 * SmartRecruiters job pages (jobs.smartrecruiters.com/<Company>/<id>-slug) open the application
 * as a heavy SPA behind an "I'm interested" button. The public postings API gives the publication
 * uuid, so the filler can open the application form at oneclick-ui directly.
 */
const JOB_PAGE = /^https?:\/\/(?:jobs|careers)\.smartrecruiters\.com\/([^/?#]+)\/(\d{6,})(?:-[^/?#]*)?/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function smartRecruitersJob(url: string): { company: string; id: string } | null {
  const match = url.match(JOB_PAGE);
  if (!match?.[1] || !match[2] || match[1].toLowerCase() === "oneclick-ui") return null;
  return { company: decodeURIComponent(match[1]), id: match[2] };
}

export function oneClickUrl(company: string, uuid: string): string {
  const c = encodeURIComponent(company);
  return `https://jobs.smartrecruiters.com/oneclick-ui/company/${c}/publication/${uuid}?dcr_ci=${c}`;
}

/** The direct application URL, or the input URL when it is not a SmartRecruiters job page or the API fails. */
export async function smartRecruitersApplyUrl(url: string, fetchImpl: typeof fetch = fetch, timeoutMs = 8_000): Promise<string> {
  const job = smartRecruitersJob(url);
  if (!job) return url;
  try {
    const api = `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(job.company)}/postings/${job.id}`;
    const response = await fetchImpl(api, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return url;
    const body = (await response.json()) as { uuid?: unknown; company?: { identifier?: unknown } };
    const uuid = typeof body.uuid === "string" ? body.uuid : "";
    if (!UUID.test(uuid)) return url;
    const company = typeof body.company?.identifier === "string" && body.company.identifier ? body.company.identifier : job.company;
    return oneClickUrl(company, uuid);
  } catch {
    return url;
  }
}

import { loadEnvFile, readConfig } from "../src/config.js";
import { compareDecisions, type NamedDecisionClient } from "../src/decision/compare.js";
import { HttpDecisionClient } from "../src/decision/client.js";
import { fitState } from "../src/decision/fit.js";
import { FIT_QUESTIONS } from "../src/decision/questions.js";
import type { CatalogListing, StudentSignals } from "../src/opportunities/types.js";

loadEnvFile(".env");
const config = readConfig(process.env);
const clients = configuredClients();
if (clients.length === 0) {
  process.stderr.write("No decision provider is configured. Set JEV_API_KEY, OPENROUTER_API_KEY, or Foundry credentials.\n");
  process.exit(1);
}

const report = await compareDecisions(samples(), clients, config.decision);
for (const row of report.rows) {
  const result = row.error
    ? row.error
    : `eligible ${row.eligible?.toFixed(2)} fit ${row.fitScore} confidence ${row.confidence?.toFixed(2)} ${row.band}`;
  process.stdout.write(`${row.label}\t${row.provider}\t${row.latencyMs}ms\t${result}\n`);
}
for (const item of report.agreements) {
  process.stdout.write(`${item.label}\tagreement\t${item.text}\n`);
}

function configuredClients(): NamedDecisionClient[] {
  const clients: NamedDecisionClient[] = [];
  if (config.decision.jevApiKey) {
    clients.push({
      name: "jev",
      client: new HttpDecisionClient({
        provider: "jev",
        apiKey: config.decision.jevApiKey,
        model: config.decision.jevModel,
        endpoint: config.decision.jevBaseUrl,
      }),
    });
  }
  if (config.decision.openRouterApiKey) {
    clients.push({
      name: "openrouter",
      client: new HttpDecisionClient({
        provider: "openrouter",
        apiKey: config.decision.openRouterApiKey,
        model: config.decision.model,
      }),
    });
  }
  if (config.decision.foundryEndpoint && config.decision.foundryApiKey) {
    clients.push({
      name: "foundry",
      client: new HttpDecisionClient({
        provider: "foundry",
        apiKey: config.decision.foundryApiKey,
        model: config.decision.foundryDeployment,
        endpoint: config.decision.foundryEndpoint,
      }),
    });
  }
  return clients;
}

function samples(): Array<{ label: string; request: { state: ReturnType<typeof fitState>; questions: typeof FIT_QUESTIONS } }> {
  return [
    {
      label: "lagos-nurse",
      request: {
        state: fitState(
          student({ field: "nursing", skills: ["nursing"] }),
          listing({ title: "Ward nurse", field: "nursing", city: "Lagos", country: "NG", skills: ["nursing"] }),
          { role: "nurse", location: "Lagos", type: "job", country: "NG", level: "bsc", remoteOnly: false },
        ),
        questions: FIT_QUESTIONS,
      },
    },
    {
      label: "python-intern",
      request: {
        state: fitState(
          student({ field: "software", skills: ["python"] }),
          listing({
            title: "Python intern",
            type: "internship",
            field: "software",
            city: "Remote",
            country: "",
            remote: "remote",
            skills: ["python"],
          }),
          { role: "python", location: "", type: "internship", country: null, level: "bsc", remoteOnly: true },
        ),
        questions: FIT_QUESTIONS,
      },
    },
    {
      label: "london-visa",
      request: {
        state: fitState(
          student({ workAuth: "needs_sponsorship" }),
          listing({
            title: "Analyst",
            city: "London",
            country: "GB",
            remote: "onsite",
            visa: "no",
            international: "no",
          }),
          { role: "analyst", location: "London", type: "job", country: "GB", level: null, remoteOnly: false },
        ),
        questions: FIT_QUESTIONS,
      },
    },
  ];
}

function student(partial: Partial<StudentSignals>): StudentSignals {
  return {
    education: "bsc",
    studyYear: 3,
    field: "software",
    basedCountry: "NG",
    nationality: "NG",
    workAuth: "unknown",
    wantsRemote: null,
    skills: [],
    experience: "",
    ...partial,
  };
}

function listing(partial: Partial<CatalogListing>): CatalogListing {
  return {
    id: partial.title ?? "listing",
    sourceId: "sample",
    externalId: partial.title ?? "listing",
    title: "Role",
    organisation: "Sample",
    url: "https://example.com/jobs/1",
    type: "job",
    field: "",
    skills: [],
    country: "",
    city: "",
    remote: "unknown",
    visa: "unknown",
    international: "unknown",
    educationLevels: ["bsc"],
    finalYearOnly: false,
    studentEligible: true,
    deadlineAt: null,
    postedAt: null,
    commitment: "",
    summary: "",
    snippet: "",
    active: true,
    fetchedAt: 0,
    ...partial,
  };
}

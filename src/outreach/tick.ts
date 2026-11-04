import { replyMentionsInterview, threadHasReply } from "./gmail.js";
import { nextFollowUpAt, REPLY_CHECK_MS } from "./policy.js";
import type { OutreachMailer } from "./flow.js";
import type { OutreachRepo } from "./repo.js";

export async function tickOutreach(input: {
  repo: OutreachRepo;
  mailer: OutreachMailer;
  now: number;
}): Promise<{ jid: string; text: string }[]> {
  const replies: { jid: string; text: string }[] = [];
  for (const thread of input.repo.listOpen(input.now)) {
    // Cheap: one metadata read per open thread, at most every 30 minutes.
    if (thread.lastCheckedAt && input.now - thread.lastCheckedAt < REPLY_CHECK_MS) continue;
    input.repo.markChecked(thread.id, input.now);
    const due = thread.followupOk === 1 ? nextFollowUpAt(thread.sentAt, thread.followupsSent) : null;
    const messages = await input.mailer.threadMessages(thread.userJid, thread.gmailThreadId).catch(() => []);
    const own = input.mailer.ownEmail(thread.userJid);
    if (threadHasReply(messages, own)) {
      const interview = replyMentionsInterview(messages, own);
      input.repo.markThread(thread.id, interview ? "interview" : "replied", thread.followupsSent, input.now);
      input.repo.logEvent("replied", thread.userJid, input.now);
      const snippet = redact(messages.find((message) => !message.from.toLowerCase().includes(own.toLowerCase()))?.snippet ?? "");
      replies.push({
        jid: thread.userJid,
        text: interview
          ? `${thread.company} replied and it mentions an interview. I stopped follow-ups.${snippet ? `\n${snippet}` : ""}`
          : `${thread.company} replied. I stopped follow-ups.${snippet ? `\n${snippet}` : ""}`,
      });
      continue;
    }
    if (due === null || due > input.now) continue;
    const sent = await input.mailer.send({
      userJid: thread.userJid,
      to: thread.email,
      subject: thread.subject.startsWith("Re:") ? thread.subject : `Re: ${thread.subject}`,
      body: followUpBody(thread.role, thread.company, thread.followupsSent),
      threadId: thread.gmailThreadId,
      inReplyTo: thread.gmailMessageId,
    });
    if (!sent) continue;
    const count = thread.followupsSent + 1;
    input.repo.logEvent("followup", thread.userJid, input.now);
    // Still "open" so a later reply is noticed; no second follow-up is ever due.
    input.repo.markThread(thread.id, "open", count, input.now);
  }
  return replies;
}

function followUpBody(role: string, company: string, _sent: number): string {
  const about = role ? `the ${role} role at ${company}` : company;
  return `Hi,\n\nI wrote a few days ago about ${about}. I'm still interested and happy to share more if useful.\n`;
}

function redact(value: string): string {
  return value.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted]").slice(0, 240);
}

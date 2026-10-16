import { replyMentionsInterview, threadHasReply } from "./gmail.js";
import { nextFollowUpAt } from "./policy.js";
import type { OutreachMailer } from "./flow.js";
import type { OutreachRepo } from "./repo.js";

export async function tickOutreach(input: {
  repo: OutreachRepo;
  mailer: OutreachMailer;
  now: number;
}): Promise<{ jid: string; text: string }[]> {
  const replies: { jid: string; text: string }[] = [];
  for (const thread of input.repo.listOpen(input.now)) {
    const due = nextFollowUpAt(thread.sentAt, thread.followupsSent);
    const messages = await input.mailer.threadMessages(thread.userJid, thread.gmailThreadId).catch(() => []);
    const own = input.mailer.ownEmail(thread.userJid);
    if (threadHasReply(messages, own)) {
      const interview = replyMentionsInterview(messages, own);
      input.repo.markThread(thread.id, interview ? "interview" : "replied", thread.followupsSent, input.now);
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
    input.repo.markThread(thread.id, count >= 2 ? "done" : "open", count, input.now);
  }
  return replies;
}

function followUpBody(role: string, company: string, sent: number): string {
  if (sent <= 0) {
    return `Hi,\n\nI wrote a few days ago about the ${role} role at ${company}. I'm still interested if it's open.\n`;
  }
  return `Hi,\n\nOne last note on the ${role} role at ${company}. I'll stop here unless I hear back.\n`;
}

function redact(value: string): string {
  return value.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted]").slice(0, 240);
}

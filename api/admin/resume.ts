import type { IncomingMessage, ServerResponse } from "node:http";
import { handleJobApplicationResume } from "../../server/job-application-resume.js";

export default function handler(req: IncomingMessage, res: ServerResponse) {
  return handleJobApplicationResume(req, res);
}

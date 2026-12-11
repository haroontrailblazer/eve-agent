import { defineChannel, POST } from "eve/channels";
import { handleTick } from "@/lib/jobs/tick";

// QStash calls this every 5 minutes, and at each job's exact time. All logic
// is in lib/jobs; Phase 5 starts background agent sessions from here too.
export default defineChannel({
  routes: [POST("/jobs/tick", (request) => handleTick(request))],
});

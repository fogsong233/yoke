import { z } from "zod";
import { allowedInTask } from "agent-team-wire/protocol/task-tools";
import { taskName } from "agent-team-wire/protocol/task";
import type { PanelTool, PanelToolset } from "agent-team-wire/protocol/panel-tools";

export function restrictedProjectTools(
  base: PanelToolset,
  access: {
    check: () => void;
    name: string;
    notes?: PanelTool;
    list: () => string;
    start?: (name: string, prompt: string, hostId?: string) => string;
    devices: () => string;
  },
): PanelToolset {
  const tools = base.tools.filter((t) => allowedInTask(t.name));
  if (access.notes) tools.push(access.notes);
  let role = base.workerReporting
    ? "Report assigned work with report_progress or finish_task."
    : "Work directly with the user. Reporting is off.";
  if (access.start) {
    role =
      "You lead this project. Delegate self-contained work to a new worker with start_task. Send only the instructions and information that worker needs.";
    const shape = {
      name: taskName,
      prompt: z.string().trim().min(1).max(16000),
      host_id: z.string().min(1).optional().describe("Device ID from list_devices."),
    };
    const start = access.start;
    tools.push(
      {
        name: "start_task",
        description:
          "Start a worker with an assignment. Omit host_id to use this device or choose an online device from list_devices.",
        shape,
        handler: (args) => {
          const { name, prompt, host_id } = z.object(shape).parse(args);
          return Promise.resolve(start(name, prompt, host_id));
        },
      },
      {
        name: "list_tasks",
        description:
          "List reporting workers in this project with their state and device, without their conversation history.",
        shape: {},
        handler: () => Promise.resolve(access.list()),
      },
      {
        name: "list_devices",
        description: "List online devices that can run a worker for this project.",
        shape: {},
        handler: () => Promise.resolve(access.devices()),
      },
    );
  }
  return {
    workerReporting: base.workerReporting,
    instructions:
      "Project " +
      JSON.stringify(access.name) +
      ". " +
      role +
      " Only the project board and project notes are shared. Use local execution tools in your own working directory. Other sessions do not share their private transcripts or files through the panel.",
    tools: tools.map((tool) => ({
      ...tool,
      handler: async (args) => {
        access.check();
        return tool.handler(args);
      },
    })),
  };
}

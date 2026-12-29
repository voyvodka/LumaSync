import { LIGHT_SCHEDULE_COMMANDS, type LightScheduleSnapshot } from "@/shared/contracts/lightSchedule";
import { invokeCommand } from "@/shared/ipcApi";

export async function getLightSchedule(): Promise<LightScheduleSnapshot> {
  return invokeCommand(LIGHT_SCHEDULE_COMMANDS.GET_LIGHT_SCHEDULE);
}

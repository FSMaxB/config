import { processGlobal } from "./process-global.ts";

// The answer to every permission prompt while unattended mode is on. The prompts show it to the
// model as the user's reason.
export const UNATTENDED_DENIAL_NOTE =
  "Unattended mode is on, so nobody was asked and this was denied automatically. Follow the unattended-mode rules: take another approach if there is an easy one, otherwise stop trying and list this denial in your final summary.";

export function currentAttendance(): Attendance {
  return attendanceState().attendance;
}

export function setAttendance(attendance: Attendance): void {
  attendanceState().attendance = attendance;
}

// Shared through globalThis like the sandbox state: the unattended extension sets it, and the
// permission prompts of every other extension read it, however often pi loads this module.
function attendanceState(): AttendanceState {
  return processGlobal("piUnattendedMode", (): AttendanceState => ({ attendance: "attended" }));
}

interface AttendanceState {
  attendance: Attendance;
}

export type Attendance = "attended" | "unattended";

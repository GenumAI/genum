import type { Job } from "../types";
import { expiredInvites } from "./expired-invites";

export const jobs: Job[] = [expiredInvites];

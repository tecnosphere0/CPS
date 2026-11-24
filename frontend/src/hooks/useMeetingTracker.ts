// src/hooks/useMeetingTracker.ts — Module 02 / §10.10 (meetings tracker)
import { useQuery, UseQueryResult, keepPreviousData } from "@tanstack/react-query";
import { pcnService } from "../services/api";
import { QK } from "../lib/queryKeys";

export type MeetingTrackerFilter = "booked" | "not-booked";

export interface MeetingTrackerRow {
  _id: string;
  id: string;
  name: string;
  createdBy?: string | null;
  booked: boolean;
  noMeeting: boolean;
  totalMeetings: number;
  nextMeeting: { date: string; type: string; status: string | null } | null;
}

export interface MeetingTrackerResponse {
  clients: MeetingTrackerRow[];
  summary: { total: number; booked: number; notBooked: number };
}

/* GET — meetings tracker across PCNs (optionally filtered by booked / not-booked) */
export const useMeetingTracker = (
  status?: MeetingTrackerFilter
): UseQueryResult<MeetingTrackerResponse, Error> =>
  useQuery({
    placeholderData: keepPreviousData,
    queryKey: QK.MEETING_TRACKER(status ? { status } : {}),
    queryFn: () =>
      pcnService
        .getMeetingTracker(status ? { status } : undefined)
        .then((r: { data: MeetingTrackerResponse }) => r.data),
    staleTime: 30_000,
  });

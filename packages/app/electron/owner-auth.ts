import type { Session } from "electron";
import { bearerHeader, readOwnerToken } from "../../shared/src/owner-token.ts";
import { addTokenHeader } from "./token-header.ts";

export function addOwnerToken(session: Pick<Session, "webRequest">, origin: string, home: string): void {
  addTokenHeader(session, origin, () => bearerHeader(readOwnerToken(home)));
}

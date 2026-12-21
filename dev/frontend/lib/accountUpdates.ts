"use client";

import { useState } from "react";
import { useAuth } from "../context/AuthContext";
import { useAccountRevalidation } from "../hooks/useAccountRevalidation";
import { allAccountResources } from "./accountChanges";

export type AccountUpdateKind = "all" | "library" | "profile" | "devices" | "interests";

// Use the authenticated room socket for library and profile revisions too.
export function useAccountRevision(kind: AccountUpdateKind) {
  const { user } = useAuth();
  const [revision, setRevision] = useState(0);
  useAccountRevalidation(user?.id,
    kind === "all" ? allAccountResources : [kind === "library" ? "playlists" : kind],
    () => setRevision(value => value + 1), { onOpen: false });
  return revision;
}

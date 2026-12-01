import type { Status } from "@contract";
import { type Accessor, createContext, useContext } from "solid-js";

/** App-wide state: the server's status, shown in the header and used by every page. */
export interface AppState {
  /** Undefined until the first status arrives. */
  status: Accessor<Status | undefined>;
  /** Reload the status, after anything that can change counts or plans. */
  refreshStatus: () => void;
  tildify: (path: string) => string;
}

/** Default-less: `useApp()` outside the provider throws. */
export const AppContext = createContext<AppState>();

export const useApp = (): AppState => useContext(AppContext);

import { beforeEach } from "vitest";
import { mockFetch } from "./helpers/fetch-mock";

// No test reaches the network: fetch throws unless a test installs its
// own routes with mockFetch.
beforeEach(() => {
  mockFetch({});
});

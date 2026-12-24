import { checkLinkFrame } from "./link-frame.js";

const CHECK_TIMEOUT_MS = 2_000;

/**
 * Why a page's own server cannot show it in a tab, as one sentence; null when
 * it can. A frame that fails to load says nothing the tab window could see.
 */
export async function describePageServerProblem(
  backend: string,
  embedderOrigin: string,
): Promise<string | null> {
  let status = 0;
  const verdict = await checkLinkFrame(
    backend,
    embedderOrigin,
    async (url, init) => {
      const response = await fetch(url, init);
      status = response.status;
      return response;
    },
    CHECK_TIMEOUT_MS,
  );
  if (!verdict.checked) {
    return "The page's server does not answer. Start it and open the page again.";
  }
  if (!verdict.embeddable) {
    return `The page's server does not allow showing the page inside Roughdraft (${verdict.reason}).`;
  }
  return status >= 400
    ? `The page's server answered with an error (${status}).`
    : null;
}

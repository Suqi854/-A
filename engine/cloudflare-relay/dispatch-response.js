// GitHub Actions accepts a dispatch asynchronously. A receipt does not
// imply that the workflow has started or that a result is available.
// https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event
export async function dispatchState(response) {
  if (!response) return 'unknown';
  if (response.status === 204) return 'accepted';
  if (response.status === 200) {
    const id = (await response.json().catch(() => null))?.workflow_run_id;
    if (Number.isSafeInteger(id) && id > 0) return 'accepted';
  }
  // An interrupted response may follow an accepted dispatch. Retain ownership.
  return response.status >= 400 && response.status < 500 && response.status !== 408
    ? 'rejected' : 'unknown';
}

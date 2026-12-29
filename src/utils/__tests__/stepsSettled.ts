import { isTravelling } from '../browserSteps';

/** Resolves once every traversal, including follow-up ones, has landed. */
export async function stepsSettled(): Promise<void> {
  let seen = '';
  for (let same = 0; same < 4; same += 1) {
    await new Promise((resolve) => setTimeout(resolve, 15));
    const now = `${isTravelling()} ${JSON.stringify(window.history.state)}`;
    if (now !== seen || isTravelling()) same = 0;
    seen = now;
  }
}

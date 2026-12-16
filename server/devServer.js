export async function isApiAlreadyRunning(port) {
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(5000)
    });
  } catch (error) {
    if (
      error.name === 'TimeoutError' ||
      ['ECONNREFUSED', 'ECONNRESET'].includes(error.cause?.code)
    ) {
      return false;
    }
    throw error;
  }

  if (!response.ok) return false;
  try {
    const health = await response.json();
    return health?.status === 'ok';
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

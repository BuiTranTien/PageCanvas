export async function request(path, body, { signal, keepalive } = {}) {
  let response;
  try {
    response = await fetch(path, {
      signal,
      ...(body === undefined ? {} : {
        method: 'POST',
        keepalive,
        headers: { 'X-PageCanvas': '1' },
        body,
      }),
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error('Không thể kết nối. Vui lòng thử lại.');
  }
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({}));
    throw Object.assign(new Error(error || 'Đã xảy ra lỗi. Vui lòng thử lại.'), { status: response.status });
  }
  return response;
}

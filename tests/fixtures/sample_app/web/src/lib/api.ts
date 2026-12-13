export const api = {
  get: (path: string) => fetch(path).then((r) => r.json()),
  post: (path: string, body: unknown) => fetch(path, { method: "POST", body: JSON.stringify(body) }).then((r) => r.json()),
};

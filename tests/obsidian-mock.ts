import type { RequestUrlParam, RequestUrlResponse, RequestUrlResponsePromise } from "obsidian";

export class App {}

export class TFile {
  constructor(public path: string) {}
}

export class Notice {
  constructor(_message: string, _duration?: number) {}
}

export function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/{2,}/g, "/");
}

type ResponseHandler = (request: RequestUrlParam) => Promise<RequestUrlResponse>;

export const requests: RequestUrlParam[] = [];
let handler: ResponseHandler = async () => {
  throw new Error("No request handler configured for this test.");
};

export function setRequestHandler(next: ResponseHandler): void {
  handler = next;
}

export function resetRequestMock(): void {
  requests.length = 0;
  handler = async () => {
    throw new Error("No request handler configured for this test.");
  };
}

export function requestUrl(request: RequestUrlParam | string): RequestUrlResponsePromise {
  const params = typeof request === "string" ? { url: request } : request;
  requests.push(params);
  const response = Promise.resolve().then(() => handler(params));
  return Object.assign(response, {
    arrayBuffer: response.then((result) => result.arrayBuffer),
    json: response.then((result) => result.json),
    text: response.then((result) => result.text),
  }) as RequestUrlResponsePromise;
}

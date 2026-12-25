/**
 * Uploading a local file (a wastage video) to /media.
 *
 * This deliberately does not go through the app's api.request(). Expo installs
 * its own WinterCG `fetch`, which builds the multipart body in JavaScript, and
 * its converter only understands strings, Blobs and objects exposing bytes():
 *
 *   } else { throw new Error('Unsupported FormDataPart implementation'); }
 *
 * A React Native file part — {uri, name, type} — falls through to that throw,
 * which is the "Unsupported FormDataPart implementation" the grading screen has
 * been failing with. Expo's own type declaration claims to accept {uri,...},
 * so the promise and the implementation disagree; this is not something the
 * caller can hold differently.
 *
 * XMLHttpRequest is React Native's own networking path, and it handles a file
 * part natively — the platform streams the bytes off disk. That matters here:
 * turning a video into a Blob first would pull the entire file into JS memory,
 * and a few minutes of phone video is tens of megabytes.
 */

import { uuid } from './uuid';

export interface UploadFileOptions {
  baseUrl: string;
  path: string;
  /**
   * Optional: the goods-in gate posts a multipart form whose photo is optional
   * — a count with no picture is still a check, and refusing one at a busy gate
   * would push people to skip the step entirely.
   */
  file?: { uri: string; name: string; type: string };
  /**
   * Several files under one field name, for a form where the pictures are part
   * of the record rather than an afterthought — a gatekeeper photographing a
   * short pallet takes three, and a two-step "record, then attach" leaves
   * receipts with no evidence whenever the second call is forgotten.
   */
  files?: { uri: string; name: string; type: string }[];
  /** Field name for `files`. Defaults to "photos". */
  filesField?: string;
  fields?: Record<string, string>;
  headers?: Record<string, string>;
  /**
   * Overrides the auto-generated Idempotency-Key, mirroring ApiClient's option
   * of the same name. Pass one when a retry must land on the same server-side
   * record; otherwise every call gets a fresh key.
   */
  idempotencyKey?: string;
  timeoutMs?: number;
}

export class UploadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'UploadError';
  }
}

/** Pulls the server's {error} message out of a failed response body. */
function messageFrom(status: number, raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { error?: string };
    if (parsed?.error) return parsed.error;
  } catch {
    // Not JSON — fall through to the status line.
  }
  return `Upload failed (HTTP ${status})`;
}

export async function uploadFile<T>({
  baseUrl,
  path,
  file,
  files,
  filesField = 'photos',
  fields = {},
  headers = {},
  idempotencyKey,
  timeoutMs = 120_000,
}: UploadFileOptions): Promise<T> {
  // Every upload here is a POST to a mutating endpoint, and the server rejects
  // those without an Idempotency-Key. ApiClient generates one automatically for
  // mutating methods; this path bypasses ApiClient entirely, so until now the
  // header was supplied by each caller remembering to. Five did. The sixth —
  // the gate pass — shipped and failed at the gate with "Idempotency-Key header
  // is required on mutating requests", after the gatekeeper had already typed
  // the count and attached the photographs.
  //
  // Generated here so a caller CANNOT forget. A caller-supplied value still
  // wins, for the retry-onto-the-same-record case.
  const finalHeaders: Record<string, string> = {
    'Idempotency-Key': idempotencyKey ?? uuid(),
    ...headers,
  };
  const form = new FormData();
  // The RN file-part convention. Cast because the DOM lib types FormData.append
  // as accepting only string | Blob.
  if (file) form.append('file', file as unknown as Blob);
  for (const f of files ?? []) form.append(filesField, f as unknown as Blob);
  for (const [key, value] of Object.entries(fields)) {
    form.append(key, value);
  }

  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${baseUrl}${path}`);
    // Content-Type is deliberately not set: the platform appends the multipart
    // boundary, and setting it by hand produces a body the server cannot split.
    for (const [key, value] of Object.entries(finalHeaders)) {
      xhr.setRequestHeader(key, value);
    }
    xhr.timeout = timeoutMs;
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText || '{}') as T);
        } catch {
          reject(new UploadError('The server returned a malformed response', xhr.status));
        }
        return;
      }
      reject(new UploadError(messageFrom(xhr.status, xhr.responseText), xhr.status));
    };
    // A video shot in a warehouse basement is the likely case, so the two
    // failure modes are named separately rather than as one generic error.
    xhr.onerror = () => reject(new UploadError('No connection while uploading', 0));
    xhr.ontimeout = () => reject(new UploadError('Upload timed out', 0));
    xhr.send(form);
  });
}

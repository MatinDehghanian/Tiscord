// U08: Cancellable upload helper with live percentage progress reporting.

export interface UploadTaskResult<T> {
  promise: Promise<T>;
  cancel: () => void;
}

export function uploadWithProgress<T>(
  url: string,
  body: FormData | Blob,
  headers: Record<string, string>,
  onProgress: (percent: number) => void,
): UploadTaskResult<T> {
  const xhr = new XMLHttpRequest();
  let cancelled = false;

  const promise = new Promise<T>((resolve, reject) => {
    xhr.open("POST", url, true);
    for (const [k, v] of Object.entries(headers)) {
      xhr.setRequestHeader(k, v);
    }
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        onProgress(Math.min(100, Math.round((ev.loaded / ev.total) * 100)));
      }
    };
    xhr.onabort = () => reject(new DOMException("Upload cancelled", "AbortError"));
    xhr.onerror = () => reject(new Error("Network error during upload"));
    xhr.onload = () => {
      if (cancelled) {
        reject(new DOMException("Upload cancelled", "AbortError"));
        return;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(100);
        try {
          resolve(JSON.parse(xhr.responseText) as T);
        } catch {
          resolve(xhr.responseText as unknown as T);
        }
      } else {
        reject(new Error(`Upload failed (${xhr.status})`));
      }
    };
    xhr.send(body);
  });

  return {
    promise,
    cancel: () => {
      cancelled = true;
      xhr.abort();
    },
  };
}

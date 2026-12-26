// The original message stays plain text. Parse only when rendering a full
// message or note, never inside the chat list, a quote button or the editor.
function messageWebUrl(address) {
  if (typeof address !== "string" || !/^https?:\/\/[^/@]/i.test(address)) return null;
  if (/[\s\x00-\x1f\x7f\\<>"\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(address)) return null;
  try {
    const url = new URL(address);
    if (url.username || url.password || !/^https?:$/.test(url.protocol)) return null;
    if (!url.hostname.startsWith("[") && (!url.hostname.includes(".") ||
        url.hostname.split(".").some(part => !part || part.startsWith("-") || part.endsWith("-")))) return null;
    return url;
  } catch {
    return null;
  }
}

function messageTextAnchor(url, labelHtml) {
  return `<a class="message-text-link" href="${escapeHtml(url.href)}" target="_blank" rel="noopener noreferrer" dir="ltr" title="Abrir en otra pestaña">${labelHtml}</a>`;
}

function renderMessageText(value, match) {
  const text = String(value ?? "");
  // A search hit can cross the start or end of a URL. Mark only the
  // overlapping text in each run, without changing the link destination.
  function fragment(start, end) {
    if (!match || match.end <= start || match.start >= end || start === end) return escapeHtml(text.slice(start, end));
    const a = Math.max(match.start, start), b = Math.min(match.end, end);
    return escapeHtml(text.slice(start, a)) + "<mark>" + escapeHtml(text.slice(a, b)) + "</mark>" + escapeHtml(text.slice(b, end));
  }
  if (!text.includes(".") || typeof linkify === "undefined") return fragment(0, text.length);

  // Preserve UTF-16 offsets, including those after emoji. Delimit pasted
  // URLs without interpreting angle brackets or quotes as message markup.
  const scan = text
    .replace(/(?:^|[\s(<])(?:javascript|vbscript|file|blob|data|mailto|tel):\S+/gi, s => " ".repeat(s.length))
    .replace(/[<>"“”‘’«»…]|[,;](?=https?:\/\/)|[\u200e\u200f](?=\s|$)/gi, " ");
  let html = "", cursor = 0;
  for (const link of linkify.find(scan, "url", { defaultProtocol: "https" })) {
    const start = link.start;
    let end = link.end;
    const previous = text[start - 1] || "";
    // Do not turn pieces of a non-web URI, a filename or an email into links.
    if (/[\\/@]/.test(previous) || !/^https?:\/\//i.test(link.href)) continue;
    if (/^\.[\p{L}\p{N}_-]/u.test(text.slice(end, end + 3)) || /^[^./]+\.(zip|mov)$/i.test(link.value)) continue;
    if (/[*_~`]/.test(previous) && text[end - 1] === previous) end--;
    const address = text.slice(start, end);
    const url = messageWebUrl(/^https?:\/\//i.test(address) ? address : "https://" + address);
    if (!url) continue;
    html += fragment(cursor, start) + messageTextAnchor(url, fragment(start, end));
    cursor = end;
  }
  return html + fragment(cursor, text.length);
}

// Some social messages have only a shared web page instead of text. Never
// turn the CRM's private attachment route or a Meta media URL into a link.
function sharedWebLink(attachment) {
  if (attachment.storagePath || !["link", "share"].includes(attachment.type) || !attachment.url) return "";
  const url = messageWebUrl(attachment.url);
  if (!url || /(^|\.)(fbcdn\.net|cdninstagram\.com|fbsbx\.com|supabase\.co)$/i.test(url.hostname) ||
      /[?&](ticket|access_token|media_token)=/i.test(url.search)) return "";
  return messageTextAnchor(url, escapeHtml(attachment.url));
}

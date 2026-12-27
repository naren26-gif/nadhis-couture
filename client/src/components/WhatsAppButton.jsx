// A real link (not window.open), so phones open the WhatsApp app and pop-up blockers leave it alone.
export default function WhatsAppButton({ href, children }) {
  return <a className="btn" href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
}

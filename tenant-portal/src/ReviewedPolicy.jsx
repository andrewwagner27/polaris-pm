// The production build contains no draft policy copy unless an effective date
// is explicitly configured after review. Policy text comes only from the repo.
export default function ReviewedPolicy({page}) {
  const policies = import.meta.env.MODUS_REVIEWED_POLICIES;
  return <main style={{maxWidth:760,margin:"auto",padding:"40px 24px 80px",background:"#fff",color:"#18181B",lineHeight:1.65}}>
    <style>{".modus-policy h2 {font-size:19px;margin:24px 0 8px}.modus-policy p {margin:12px 0}.modus-policy a {color:#21577b;text-decoration:underline}"}</style>
    <p>Modus Labs, LLC · Effective {policies?.date}</p>
    <article className="modus-policy" dangerouslySetInnerHTML={{__html:policies?.[page]}} />
  </main>;
}

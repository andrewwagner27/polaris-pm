// The shared look of the landlord list pages (Tenants, Money, Reports): cards, one toolbar row, quiet tables and dots.
// Edges come from the shell (LandlordLayout). Big monitors scale up in the same steps as Overview and Maintenance.
import { C } from "./landlordTheme.js";

export const TONE = { green: C.greenFill, amber: C.amberFill, red: C.red, blue: "#64748B", muted: C.borderStrong };
export const INK = { green: C.green, amber: C.amber, red: C.red, blue: C.textSub, muted: C.textMuted };

export const PAGE_CSS = `
  .pg{color:${C.text};font-family:var(--m-font);--th-top:56px;}
  @media (min-width:2000px){.pg{zoom:1.2;--th-top:46.6px;} .pg [style*="position: fixed"]>*{max-height:75vh!important;}}
  @media (min-width:2400px){.pg{zoom:1.4;--th-top:52px;} .pg [style*="position: fixed"]>*{max-height:64vh!important;}}
  @media (min-width:2800px){.pg{zoom:1.6;--th-top:45.5px;} .pg [style*="position: fixed"]>*{max-height:56vh!important;}}
  .pg :is(button,a,select,input):focus-visible{outline:2px solid ${C.focus};outline-offset:2px;}
  .pg-head{display:flex;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:18px;}
  .pg-head h1{font-size:clamp(22px,4vw,28px);font-weight:600;margin:0;} .pg-head p{margin:3px 0 0;font-size:13px;color:${C.textMuted};}
  .pg-card{background:${C.surface};border-radius:14px;box-shadow:${C.shadow};}
  .pg-kpis{display:grid;grid-template-columns:repeat(var(--n,3),minmax(0,1fr));gap:16px;margin-bottom:20px;}
  .pg-kpi{display:flex;flex-direction:column;padding:16px 18px;min-width:0;}
  .pg-kpi-label{font-size:13px;color:${C.textSub};} .pg-kpi-value{font-size:26px;font-weight:600;line-height:1.2;margin-top:8px;font-variant-numeric:tabular-nums;letter-spacing:-.01em;overflow-wrap:anywhere;}
  .pg-kpi-note{display:flex;align-items:flex-end;justify-content:space-between;gap:10px;min-height:22px;margin-top:auto;padding-top:8px;font-size:12.5px;color:${C.textMuted};}
  .pg-bars{display:inline-flex;align-items:flex-end;gap:3px;height:22px;flex-shrink:0;} .pg-bars span{width:7px;border-radius:1.5px;}
  .pg-bar{display:flex;align-items:center;justify-content:space-between;gap:6px 24px;flex-wrap:wrap;border-bottom:1px solid ${C.hairline};margin-bottom:16px;}
  .pg-tabs{display:flex;gap:22px;overflow-x:auto;scrollbar-width:none;align-self:flex-end;} .pg-tabs::-webkit-scrollbar{display:none;}
  .pg-tab{min-height:46px;padding:0;background:none;border:none;border-bottom:2px solid transparent;font:inherit;font-size:14px;font-weight:500;color:${C.textMuted};white-space:nowrap;cursor:pointer;transition:color .15s;}
  .pg-tab:hover{color:${C.text};} .pg-tab[aria-selected="true"]{color:${C.text};font-weight:600;border-bottom-color:${C.primary};} .pg-tab:focus-visible{outline-offset:-2px!important;}
  .pg-tab i{font-style:normal;font-weight:500;margin-left:6px;color:${C.textMuted};font-variant-numeric:tabular-nums;}
  .pg-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-bottom:8px;} .pg-tools:empty{display:none;}
  .pg-search{display:flex;align-items:center;gap:8px;min-height:36px;width:260px;padding:0 12px;border-radius:9px;background:${C.surface};box-shadow:${C.shadow};color:${C.textMuted};}
  .pg-search:focus-within{box-shadow:0 0 0 2px ${C.focus};} .pg-search input{flex:1;min-width:0;border:none;outline:none!important;background:transparent;color:${C.text};font:inherit;font-size:13.5px;}
  .pg-select{position:relative;display:inline-flex;align-items:center;max-width:100%;color:${C.textSub};}
  .pg-select select{appearance:none;-webkit-appearance:none;field-sizing:content;max-width:100%;min-height:36px;padding:0 32px 0 12px;border:none;border-radius:9px;background:${C.surface};box-shadow:${C.shadow};color:${C.text};font:inherit;font-size:13px;font-weight:500;text-overflow:ellipsis;cursor:pointer;color-scheme:${C.scheme};}
  .pg-select select:hover{box-shadow:${C.shadowHover};} .pg-select svg{position:absolute;right:10px;pointer-events:none;}
  .pg-date{min-height:36px;padding:0 12px;border:none;border-radius:9px;background:${C.surface};box-shadow:${C.shadow};color:${C.text};font:inherit;font-size:13px;color-scheme:${C.scheme};}
  .pg-card :is(.pg-select select,.pg-date){background:${C.raised};box-shadow:none;}
  .pg-seg{display:inline-flex;gap:2px;padding:4px;border-radius:11px;background:${C.raised};max-width:100%;overflow-x:auto;scrollbar-width:none;}
  .pg-seg button{min-height:30px;padding:0 12px;border:none;border-radius:8px;background:transparent;font:inherit;font-size:13px;font-weight:500;color:${C.textSub};white-space:nowrap;cursor:pointer;transition:background .15s,color .15s;}
  .pg-seg button:hover{color:${C.text};} .pg-seg button[aria-pressed="true"]{background:${C.surface};color:${C.text};box-shadow:${C.shadow};} .pg-seg i{font-style:normal;margin-left:5px;color:${C.textMuted};font-variant-numeric:tabular-nums;}
  .pg-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:34px;padding:0 12px;border:1px solid ${C.border};border-radius:9px;background:transparent;color:${C.textSub};font:inherit;font-size:12.5px;font-weight:500;white-space:nowrap;cursor:pointer;transition:background .15s,color .15s,border-color .15s;}
  .pg-btn:hover:not(:disabled),tr:hover .pg-btn.lift,.pg-btn.lift:focus-visible{background:${C.primary};border-color:${C.primary};color:${C.onPrimary};} .pg-btn:disabled{opacity:.5;cursor:default;}
  .pg-link{border:none;background:none;padding:4px 0;font:inherit;font-size:13px;font-weight:500;color:${C.text};cursor:pointer;white-space:nowrap;} .pg-link:hover{text-decoration:underline;}
  .pg-alerts{display:grid;gap:2px;margin-bottom:16px;} .pg-alert{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-height:32px;font-size:13.5px;color:${C.textSub};}
  .pg-dot{display:inline-block;width:7px;height:7px;border-radius:50%;flex-shrink:0;} .pg-status{display:inline-flex;align-items:center;gap:7px;font-size:12.5px;font-weight:400;color:${C.textSub};white-space:nowrap;}
  .pg-tablewrap{overflow-x:auto;} .pg-table{width:100%;border-collapse:collapse;font-size:13.5px;font-variant-numeric:tabular-nums;}
  .pg-table th{padding:11px 16px;font-size:12.5px;font-weight:500;color:${C.textMuted};text-align:left;white-space:nowrap;background:${C.surface};box-shadow:inset 0 -1px 0 ${C.hairline};}
  .pg-table td{padding:12px 16px;color:${C.textSub};text-align:left;vertical-align:middle;border-top:1px solid ${C.hairline};} .pg-table tbody tr:first-child td{border-top:none;}
  .pg-table :is(th,td).r{text-align:right;} .pg-table td.r{white-space:nowrap;} .pg-table td.b{color:${C.text};font-weight:500;}
  .pg-table tbody tr{transition:background .15s;} .pg-table tbody tr:not(.plain):hover{background:${C.scheme === "light" ? "#F9F8F4" : C.raised};}
  .pg-table tr.total td{font-weight:600;color:${C.text};border-top:1px solid ${C.border};} .pg-table tr.section td{padding-top:18px;font-size:12.5px;font-weight:600;color:${C.textMuted};}
  .pg-sort{background:none;border:none;padding:0;font:inherit;color:inherit;cursor:pointer;} .pg-sort:hover{color:${C.text};}
  .pg-sub{display:block;margin-top:2px;font-size:12.5px;font-weight:400;color:${C.textMuted};}
  .pg-empty{padding:36px 20px;text-align:center;font-size:14px;color:${C.textSub};}
  .pg-notes{margin:0;padding:14px 18px;border-top:1px solid ${C.hairline};font-size:12.5px;line-height:1.55;color:${C.textMuted};} .pg-notes p{margin:0 0 4px;}
  @media (min-width:1100px){.pg-stick,.pg-stick .pg-tablewrap{overflow:clip;} .pg-stick .pg-table th{position:sticky;top:var(--th-top);z-index:2;}}
  @media (max-width:1024px){.pg :is(.pg-btn,.pg-select select,.pg-date,.pg-search),.pg-link{min-height:44px;} .pg-seg button{min-height:44px;} .pg-tab{min-width:44px;}}
  @media (max-width:900px){.pg-kpis{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;} .pg-kpi:last-child:nth-child(odd){grid-column:1/-1;}}
  @media (max-width:720px){
    .pg-alert{flex-wrap:nowrap;}
    .pg-kpi{padding:14px;} .pg-kpi-value{font-size:20px;} .pg-search{width:100%;} .pg-search input,.pg-select select,.pg-date{font-size:16px;} .pg-tools{width:100%;}
    .pg-table.cards,.pg-table.cards :is(tbody,tr,td){display:block;width:100%;} .pg-table.cards thead{display:none;}
    .pg-table.cards tr{padding:10px 0;border-top:1px solid ${C.hairline};} .pg-table.cards tbody tr:first-child{border-top:none;}
    .pg-table.cards td{display:flex;justify-content:space-between;gap:14px;padding:4px 16px;border:none!important;text-align:right;white-space:normal!important;overflow-wrap:anywhere;}
    .pg-table.cards td::before{content:attr(data-label);flex-shrink:0;text-align:left;font-size:12.5px;font-weight:400;color:${C.textMuted};} .pg-table.cards td[data-label=""]::before{content:none;}
    .pg-table.cards td.lead{justify-content:flex-start;text-align:left;font-size:14.5px;font-weight:600;} .pg-table.cards td.lead::before{content:none;} .pg-table.cards td.none{display:none;} .pg-table.cards tr.detail td{display:block;}
  }
  @media (prefers-reduced-motion:reduce){.pg *{transition:none!important;}}
`;

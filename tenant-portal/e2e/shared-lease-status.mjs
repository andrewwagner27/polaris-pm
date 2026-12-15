// node e2e/shared-lease-status.mjs — render the Tenants list against synthetic data only.
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { build } from "vite";

const mocks = {
  "./LandlordLayout": "export default ({children}) => children",
  "./supabase": "export const supabase = { functions: { invoke: async () => ({data:{unfinished:['third'],stages:{third:'Link bank'}}}) } }",
  "./lib/preload": "export const registerPreload = () => {}",
  "./lib/propertyScope": `
    export const ALL = "all", preloadScoped = () => {};
    export const usePropertyScope = () => ({selectedPropertyId:ALL,isAll:true});
    export const useScopedLoad = () => ({data:{
      units: [{id:"unit", unit_number:"12",rent_amount:1500}],
      tenants: [
        {id:"first", name:"Alex Smith", unit_id:"unit",user_id:"a"},
        {id:"second", name:"Jamie Smith", unit_id:"unit"},
        {id:"third", name:"Pat Lee", unit_id:"unit",user_id:"b"},
        {id:"fourth", name:"Sam Green", unit_id:"unit",invite_sent_at:"2026-01-01"},
        {id:"solo", name:"Taylor Jones",user_id:"c"}
      ]
    }});
  `,
};
const result = await build({
  logLevel: "error",
  plugins: [{
    name: "tenant-fixtures",
    enforce: "pre",
    resolveId(id, importer) {
      if (id === "fixture") return "\0fixture";
      if (importer?.endsWith("/LandlordTenants.jsx") && Object.hasOwn(mocks, id)) return "\0" + id;
    },
    load(id) {
      if (id === "\0fixture") return `
        import {createElement as h} from "react";
        import {createRoot} from "react-dom/client";
        import {MemoryRouter, useLocation} from "react-router-dom";
        import Tenants from "/src/LandlordTenants.jsx";
        const Location = () => h("output", null, useLocation().pathname);
        createRoot(document.body).render(h(MemoryRouter, null, h(Tenants), h(Location)));
      `;
      if (id.startsWith("\0")) return mocks[id.slice(1)];
    },
  }],
  build: {write:false, rollupOptions:{input:"fixture"}},
});
const code = result.output.find(item => item.isEntry).code;
const browser = await chromium.launch();
try {
  for (const width of [1280, 375]) {
    const page = await browser.newPage({viewport:{width,height:900}});
    page.setDefaultTimeout(4000);
    page.on("pageerror", error => console.error(error.message));
    await page.addScriptTag({content:code,type:"module"});
    await page.getByText("Next step: Link bank").waitFor();
    const leases = page.locator(width < 768 ? ".t-card" : "tbody tr");
    assert.equal(await leases.count(), 2);
    for (const [name, status] of [["Alex Smith","Registered"],["Jamie Smith","Not invited"],["Pat Lee","Next step: Link bank"],["Sam Green","Invite sent"]]) {
      const link = page.getByRole("link", {name:new RegExp(name)});
      assert.equal(await link.locator(".t-badge").innerText(), status);
    }
    await page.getByLabel("Search tenants").fill("Green");
    assert.equal(await leases.count(), 1);
    await page.getByRole("link", {name:/Jamie Smith/}).click();
    await page.locator("output").getByText("/landlord/tenants/second").waitFor();
    console.log(width, "shared lease statuses, search and profile navigation passed");
    await page.close();
  }
} finally {
  await browser.close();
}

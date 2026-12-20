// Run from tenant-portal. Pass --capture to refresh the synthetic review images.
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { build } from "vite";

const mocks = {
  "./TenantLayout": "export default ({children}) => children",
  "./BankAccountSetup": "export default () => null",
  "./lib/stripeClient": "export const stripePromise = null",
  "./lib/tenantClaim": "export const claimTenantRecord = async()=>({ok:true}), CLAIM_MESSAGES = {}",
  "./useTenant": `
    import {buildTenantProfile} from "/src/tenantProfile.js";
    const tenant = buildTenantProfile({authUser:{id:"sample",email:"sample@example.com"},tenantData:window.row});
    export const useTenant=()=>({tenant}), clearTenantCache=()=>{};
  `,
  "./supabase": `
    export const supabase = {
      auth:{getSession:async()=>({data:{session:{user:{id:"sample",user_metadata:{tenant_id:"fixture"}}}}}),updateUser:async()=>({})},
      functions:{invoke:async()=>({data:{}})},
      rpc:async(name,args)=>{
        window.calls.push({name,...args});
        if(name==="modus_alert_preferences"){
          if(window.fail) return {error:true};
          if(args.action==="enable") window.enabled=true;
          if(args.action==="disable") window.enabled=false;
          return {data:{mode:"pilot",enabled:!!window.enabled,last4:"0127",counts:[4,2,1]}};
        }
        return window.fail ? {error:{message:"Reply START"}} : {data:args.p_enabled};
      },
      from(table){
        return {
          select(column,options){
            if(options?.head && column==="id" && options.count==="exact") this.count=8;
            return this;
          },
          or(){return this}, gte(){return this}, not(){return this},
          eq(field,value){
            if(field==="sms_consent") this.count=3;
            if(field==="sms_delivery_status") this.count=4;
            return this;
          },
          in(field,values){this.count=window.fail?null:values.includes("sent")?2:1;return this},
          maybeSingle:async()=>({data:{role:"tenant"}}), single:async()=>({data:window.row})
        };
      }
    };
  `,
};
const result = await build({
  logLevel:"error",
  plugins:[{
    name:"sms-fixtures", enforce:"pre",
    resolveId(id, importer){
      if (id === "../TenantLayout") return "\0./TenantLayout";
      if (/^\.\.?\/supabase(\.js)?$/.test(id)) return "\0./supabase";
      if(id==="fixture") return "\0fixture";
      if(importer?.match(/\/(AccountScreen|TenantOnboarding|SmsOverview|TextAlertsPrompt)\.jsx$/) && Object.hasOwn(mocks,id)) return "\0"+id;
    },
    load(id){
      if(id==="\0fixture") return `
        import {createElement as h} from "react";
        import {createRoot} from "react-dom/client";
        import {MemoryRouter} from "react-router-dom";
        import Account from "/src/AccountScreen.jsx";
        import Setup from "/src/TenantOnboarding.jsx";
        import Dashboard from "/src/SmsOverview.jsx";
        import Prompt from "/src/TextAlertsPrompt.jsx";
        import css from "/src/index.css?inline";
        document.head.appendChild(document.createElement("style")).textContent=css;
        createRoot(document.body).render(h(MemoryRouter,{initialEntries:["/setup?tenant_id=fixture"]},
          h({account:Account,setup:Setup,dashboard:Dashboard,prompt:()=>h(Prompt,{row:window.row})}[window.screenName])));
      `;
      if(id.startsWith("\0")) return mocks[id.slice(1)];
    },
  }],
  build:{write:false,rollupOptions:{input:"fixture"}},
});
const code=result.output.find(item=>item.isEntry).code;
const browser=await chromium.launch();
const errors=[];
async function render(screenName, consent=false){
  const page=await browser.newPage({viewport:{width:screenName==="dashboard"?740:390,height:900}});
  await page.context().setOffline(true);
  page.setDefaultTimeout(4000);
  page.on("pageerror",e=>errors.push(e.message));
  await page.evaluate(({screenName,consent})=>{
    window.screenName=screenName;
    window.row={id:"fixture",name:"Taylor Example",phone:"(614) 555-0127",sms_consent:consent};
    window.calls=[];
    document.body.style.cssText="background:#0B0D10;font-family:Arial";
  },{screenName,consent});
  await page.addScriptTag({content:code,type:"module"});
  return page;
}
async function capture(locator,name){
  if(process.argv.includes("--capture")) await locator.screenshot({path:"docs/sms-review/"+name+".png",animations:"disabled"});
}
try {
  for(const agree of [false,true]){
    const page=await render("setup");
    const check=page.getByRole("checkbox");
    await page.locator("#setup-phone").evaluate(el=>el.value);
    await page.waitForFunction(()=>document.querySelector("#setup-phone")?.value.includes("0127"));
    assert.equal(await check.isChecked(),false);
    if(!agree) await capture(page.locator("form"),"signup");
    await check.check();
    await page.locator("#setup-phone").fill("6145550128");
    assert.equal(await check.isChecked(),false);
    if(agree) await check.check();
    await page.locator("form button[type=submit]").click();
    await page.getByText("Create a password",{exact:true}).waitFor();
    const calls=await page.evaluate(()=>window.calls);
    assert.equal(calls.length,Number(agree));
    if(agree) assert.equal(calls[0].p_phone.replace(/^\+?1/,""),"6145550128");
  }
  for(const consent of [false,true]){
    const page=await render("account",consent);
    const toggle=page.getByRole("switch");
    await page.getByText(/ending in 0127/).waitFor();
    assert.equal(await toggle.getAttribute("aria-checked"),String(consent));
    if(!consent) await capture(page.getByText("Notification Preferences").locator(".."),"settings");
    const phone=page.locator("input[type=tel]");
    await phone.fill("6145550128");
    assert.equal(await toggle.isEnabled(),consent);
    if(!consent){
      await phone.fill("6145550127");
      await page.evaluate(()=>window.fail=true);
      await toggle.click();
      await page.getByRole("alert").waitFor();
      assert.equal(await toggle.getAttribute("aria-checked"),"false");
      await page.evaluate(()=>window.fail=false);
    }
    await toggle.click();
    await page.locator('[role=switch][aria-checked="'+!consent+'"]').waitFor();
    assert.equal(await page.evaluate(()=>window.calls.at(-1).p_phone),"(614) 555-0127");
  }
  for(const yes of [true,false]){
    const page=await render("prompt");
    await page.getByText(/ending in/).waitFor();
    assert.equal(await page.evaluate(()=>window.calls.length),0);
    const button=page.getByRole("button",{name:yes?"Yes, text me":"No thanks"});
    await page.evaluate(()=>window.fail=true);
    await button.click();
    await page.getByRole("alert").waitFor();
    await page.evaluate(()=>window.fail=false);
    await button.click();
    if(yes) await page.getByRole("status").waitFor(); else await page.getByRole("heading").waitFor({state:"detached"});
    const call=await page.evaluate(()=>window.calls.at(-1));
    assert.deepEqual([call.p_tenant,call.p_enabled,call.p_phone,call.p_method],["fixture",yes,"(614) 555-0127","tenant-settings"]);
  }
  const answered=await render("prompt",true);
  await answered.waitForTimeout(300);
  assert.equal(await answered.getByRole("heading").count(),0);
  const page=await render("dashboard");
  await page.getByText("3 of 8").waitFor();
  for(const n of ["4","2","1"]) await page.getByText(n,{exact:true}).waitFor();
  await capture(page.getByRole("region"),"overview");
  const ownerBox=page.getByRole("checkbox");
  const testButton=page.getByRole("button",{name:/Send one test/});
  assert.equal(await testButton.isEnabled(),false);
  await capture(ownerBox.locator("../.."),"owner");
  await ownerBox.check();
  await testButton.click();
  await page.getByText(/One test queued/).waitFor();
  await ownerBox.uncheck();
  assert.equal(await testButton.isEnabled(),false);
  await page.evaluate(()=>window.fail=true);
  await page.getByText("Refresh",{exact:true}).click();
  await page.getByRole("alert").waitFor();
  assert.equal(await page.getByText("3 of 8").count(),0);
  assert.deepEqual(errors,[]);
  console.log("SMS signup, settings, home question, consent recovery and dashboard passed offline.");
} finally {
  if(errors.length) console.error(errors);
  await browser.close();
}

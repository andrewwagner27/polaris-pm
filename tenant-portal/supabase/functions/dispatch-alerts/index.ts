import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { dispatch } from "./worker.js";

Deno.serve(req => {
  const env = Deno.env.toObject();
  const db = createClient(env.SUPABASE_URL,env.SUPABASE_SERVICE_ROLE_KEY);
  return dispatch(req,{env, rpc:async (fn:string,args:Record<string,unknown>)=>{
    const {data,error}=await db.rpc(fn,args);
    if(error) throw error;
    return data;
  }});
});

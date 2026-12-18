import {uiText} from "./locale.js";
export async function observe(action,signal){
  const headers={"Content-Type":"application/json"};
  if(action==="storage_snapshot")headers["X-PD-Action"]="reflection";
  const res=await fetch("/api/v1/reflection",{method:"POST",signal,headers,cache:"no-store",body:JSON.stringify({action})});
  if(!res.ok)throw Error(uiText("读取失败"));
  return res.json();
}

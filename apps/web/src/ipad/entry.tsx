import {installTabletServices} from "./services.ts";
import { DeviceFileLabels } from "@work-system/ui/patterns/files/device-labels";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@work-system/ui/components/ui/button";
import { DesktopAddWorkspace } from "../features/account/add-workspace.tsx";
import type { RegistrationIdentity } from "../registered-workspaces.ts";
import { sameRegistration } from "../unread.ts";
import { tabletRequest } from "./git/disk.ts";
import { padAction } from "./native.ts";
import "./entry.css";
import "./shell.css";
import "./chat.css";

const deviceFileLabels={reveal:"Show in Files",preview:"Quick Look"};
type Saved = RegistrationIdentity & {id:string;signedIn:boolean;workspaceName:string;memberEmail:string};
interface Registrations {origin:string;active:string;registrations:Saved[]}

export function parseWorkspace(value:string) {
 if (!value||/[\\\u0000-\u001f]/.test(value))throw Error("Invalid server address");
 const url=new URL(value.includes("://")?value:"https://"+value);
 if(!["http:", "https:"].includes(url.protocol)||url.username||url.password||url.search||url.hash||
 (url.pathname!=="/"&&!/^\/(?:invite|reset)\/[^/]+\/?$/.test(url.pathname)))throw Error("Invalid workspace link");
 return url;
}

function openRegistration(input:object){
 window.dispatchEvent(new Event("work-system:save-layout"));
 return tabletRequest<Registrations>("choose",input);
}

function installBridge(current:Registrations,add:(address:string)=>void){
 const lookup=(entry:RegistrationIdentity)=>{
  const saved=current.registrations.find(row=>sameRegistration(row,entry));
  if(!saved)throw Error("This workspace is no longer available.");
  return saved.id;
 };
 window.workSystemWorkspaces={
  origin:current.origin,
  initialRegistrations(active){
   return {active, registrations:current.registrations.map(row=>({...row,notifications:0}))};
  },
  async manage(){add("");},
  async openAddWorkspace(address){add(address);},
  async select(row){
   await openRegistration({id:lookup(row)});
   location.replace("/");
  },
  async remove(row){
   const id=lookup(row);
   const updated=await openRegistration({id,remove:true});
   if(id===current.active)location.replace("/");
   else {
    Object.assign(current,updated);
    const active=current.registrations.find(r=>r.id===current.active);
    if(active)window.dispatchEvent(new CustomEvent("work-system:workspace-unread",{detail:window.workSystemWorkspaces?.initialRegistrations?.(active)}));
   }
  }
 };
}

export default function TabletEntry({children}:{children:ReactNode}){
 const [current,setCurrent]=useState<Registrations>();
 const [address,add]=useState<string>();
 const [attempt,retry]=useState(0);
 const [failed,fail]=useState(false);
 useEffect(()=>{
  document.documentElement.dataset.platform="ipad";
  installTabletServices();
  const signal=new AbortController();
  const read=async()=>{
   fail(false);
   try{
    const registrations=await tabletRequest<Registrations>("registrations",{},signal.signal);
    if(signal.signal.aborted)return;
    if(registrations.origin)installBridge(registrations,add);
    setCurrent(registrations);
   }catch{if(!signal.signal.aborted)fail(true);}
  };
  void read();
  return()=>{signal.abort();delete window.workSystemWorkspaces;};
 },[attempt]);
 useEffect(()=>{
  const root=document.documentElement;
  function changed(){void padAction("appearance",{dark:root.classList.contains("dark")}).catch(()=>{});}
  const observer=new MutationObserver(changed);
  observer.observe(root,{attributes:true,attributeFilter:["class"]});
  changed();
  return()=>observer.disconnect();
 },[]);
 if(failed)return <main className="grid min-h-dvh place-content-center justify-items-center gap-4"><p role="alert">Couldn’t load your workspaces.</p><Button onClick={()=>retry(attempt+1)}>Try again</Button></main>;
 if(!current)return null;
 const starting=!current.origin;
 const connecting=starting||address!==undefined;
 return <>
 {!starting&&<div hidden={connecting} className="ipad-workspace"><DeviceFileLabels value={deviceFileLabels}>{children}</DeviceFileLabels></div>}
 {connecting&& <div className="ipad-access"><DesktopAddWorkspace
  initialAddress={address}
  onBack={starting?undefined:()=>add(undefined)}
  connect={async value=>{
    const url=parseWorkspace(value);
    const trustedLAN=url.protocol==="http:";
    const unknown=!current.registrations.some(row=>row.origin===url.origin);
    if((trustedLAN || (url.pathname!=="/"&&unknown))&&
      !await padAction<boolean>("confirmAddress",{origin:url.origin,unencrypted:trustedLAN}))return;
    await openRegistration({address:url.origin,trustedLAN});
    if(url.pathname!=="/")history.replaceState(null,"",url.pathname);
    else history.replaceState(null,"","/");
    location.reload();
  }}
 /></div>}
 </>;
}

import {type RepositoryAccess, tabletDisk,tabletGitHttp,tabletRequest, remoteUrl} from "./disk.ts";
import git from "isomorphic-git";
import { LocalCommandError } from "../../features/local/client.ts";

export type Repo = RepositoryAccess & {
 dir:string;
 fs:ReturnType<typeof tabletDisk>;
 http:ReturnType<typeof tabletGitHttp>;
};

const locks=new Map<string, Promise<void>>();

// Only one writer may replace a work tree or move HEAD at a time. One tab's
// late save must observe the other tab's new revision before checking its own.
export async function withTabletRepo<T>(
 projectId:string,run:(repo:Repo)=>Promise<T>,signal?:AbortSignal,folder?:{method:"clone"|"existing";grantId:string}
):Promise<T>{
 if(!projectId) throw new LocalCommandError("invalid_input","Choose a project.");
 const before=locks.get(projectId) ?? Promise.resolve();
 let finish!:()=>void;
 const next = new Promise<void>(resolve=>{finish=resolve});
 locks.set(projectId,next);
 await before;
 try {
  signal?.throwIfAborted();
  const access=await tabletRequest<RepositoryAccess>("checkout",{projectId,folder},signal);
  if(access.identity.projectId!==projectId || !access.lease)
    throw new LocalCommandError("forbidden","This working copy belongs to another project.");
  const repo:Repo={...access,dir:"/repo",fs:tabletDisk(access.lease,signal), http:tabletGitHttp(access,signal)};
  if(!folder && await hasRepository(repo)){
    await requireRepository(repo);
    const {recover}=await import("./ops/transaction.ts");
    await recover(repo);
  }
  const result=await run(repo);
  if(folder) await tabletRequest("folder",{lease:repo.lease},signal);
  return result;
 }finally{
  finish();
  if(locks.get(projectId)===next)locks.delete(projectId);
 }
}

export async function hasRepository(repo:Repo) {
 try{
  return (await repo.fs.promises.lstat(repo.dir+"/.git/HEAD")).isFile();
 }catch(error){
  if(error instanceof Error && "code" in error && error.code==="ENOENT")return false;
  throw error;
 }
}

export async function requireRepository(repo:Repo){
 if(!await hasRepository(repo))throw new LocalCommandError("not_connected","Clone the repository on this iPad first.");
 const url=await git.getConfig({fs:repo.fs,dir:repo.dir,path:"remote.origin.url"});
 if(url!==remoteUrl(repo.identity))throw new LocalCommandError("wrong_repository","This folder belongs to another repository.");
}

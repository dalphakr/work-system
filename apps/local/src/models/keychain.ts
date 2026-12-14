import { spawn } from "node:child_process";
import { LocalError } from "../http.ts";

// JXA is included with macOS. Only this fixed program appears in a process listing.
// The credential is passed on stdin and is never part of a shell command.
const program = `
ObjC.import("Foundation");ObjC.import("Security");ObjC.import("LocalAuthentication");
function run(){
  // Each request owns its osascript process. File keychains can prompt independently of LAContext.
  if($.SecKeychainSetUserInteractionAllowed(false)!==0)throw new Error("Keychain interaction guard failed.");
  const context=$.LAContext.alloc.init;
  context.interactionNotAllowed=true;
  if(!context.interactionNotAllowed)throw new Error("Keychain authentication guard failed.");
  const native=ObjC.castRefToObject;
  const json=$.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const input=JSON.parse($.NSString.alloc.initWithDataEncoding(json,$.NSUTF8StringEncoding).js);
  const query=$.NSMutableDictionary.alloc.init;
  query.setObjectForKey(context,native($.kSecUseAuthenticationContext));
  query.setObjectForKey(native($.kSecClassGenericPassword),native($.kSecClass));
  query.setObjectForKey($(input.service),native($.kSecAttrService));
  query.setObjectForKey($(input.id),native($.kSecAttrAccount));
  let status;
  if(input.op==="save"){
    const value=$(input.value).dataUsingEncoding($.NSUTF8StringEncoding);
    const update=$.NSMutableDictionary.alloc.init;
    update.setObjectForKey(value,native($.kSecValueData));
    status=$.SecItemUpdate(query,update);
    if(status===-25300){query.setObjectForKey(value,native($.kSecValueData));status=$.SecItemAdd(query,null);}
  }else if(input.op==="read"){
    query.setObjectForKey(native($.kCFBooleanTrue),native($.kSecReturnData));
    const ref=Ref();status=$.SecItemCopyMatching(query,ref);
    if(status===0)return JSON.stringify({status,value:$.NSString.alloc.initWithDataEncoding(native(ref[0]),$.NSUTF8StringEncoding).js});
  }else{status=$.SecItemDelete(query);}
  return JSON.stringify({status});
}`;
export async function keychain(
  op: "save" | "read" | "remove",
  id: string,
  value?: string,
  service:
    | "Work System ChatGPT plan"
    | "Work System personal model"
    | "Work System device plugin cache" = "Work System personal model",
): Promise<string | null> {
  if (process.platform !== "darwin")
    throw new LocalError(
      "keychain_unavailable",
      "macOS Keychain is unavailable.",
    );
  const proc = spawn(
    "/usr/bin/osascript",
    ["-l", "JavaScript", "-e", program],
    { stdio: ["pipe", "pipe", "ignore"] },
  );
  const timer = setTimeout(() => proc.kill(), 30000);
  try {
    const result = await new Promise<string>((resolve, reject) => {
      let output = "";
      proc.stdout.setEncoding("utf8");
      proc.stdout.on("data", (chunk: string) => {
        output += chunk;
      });
      proc.once("error", reject);
      proc.stdin.once("error", reject);
      proc.once("close", (code) =>
        code === 0
          ? resolve(output)
          : reject(new Error("Keychain request failed.")),
      );
      proc.stdin.end(JSON.stringify({ op, id, value, service }));
    });
    const reply: unknown = JSON.parse(result);
    if (reply && typeof reply === "object" && "status" in reply) {
      if (reply.status === -25300 && op !== "save") return null;
      if (reply.status === 0)
        return "value" in reply && typeof reply.value === "string"
          ? reply.value
          : null;
    }
    throw new Error("Keychain request failed.");
  } catch {
    throw new LocalError(
      "keychain_unavailable",
      "Could not access the device Keychain.",
      503,
    );
  } finally {
    clearTimeout(timer);
  }
}

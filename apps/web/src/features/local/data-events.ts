import { deviceChangeScope } from "@work-system/protocol/device-data";

export const localDataChanged = "work-system:local-data-changed";
export const localDataChange = deviceChangeScope.pick({
  rdb: true,
  expectedMemberId: true,
  expectedWorkspaceId: true,
});

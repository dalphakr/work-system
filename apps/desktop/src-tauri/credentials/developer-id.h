#import "protocol.h"

// Developer ID builds trust the Apple team instead of one certificate,
// so a renewed certificate keeps the same code identity on both sides.
#undef WS_REQUIREMENT
#define WS_REQUIREMENT(identifier) @"identifier \"" identifier "\" and anchor apple generic" \
  " and certificate 1[field.1.2.840.113635.100.6.2.6] exists" \
  " and certificate leaf[field.1.2.840.113635.100.6.1.13] exists" \
  " and certificate leaf[subject.OU] = \"" WS_TEAM_ID "\"" \
  " and !(entitlement[\"com.apple.security.get-task-allow\"] exists)" \
  " and !(entitlement[\"com.apple.security.cs.allow-dyld-environment-variables\"] exists)" \
  " and !(entitlement[\"com.apple.security.cs.disable-library-validation\"] exists)"

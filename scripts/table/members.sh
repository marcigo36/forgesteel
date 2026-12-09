#!/usr/bin/env bash
# FORK: manage the table's allowlist (Firestore members/{email}) from the command line.
# Uses the Firebase CLI's login (npx firebase-tools login); the project comes from .firebaserc.
#
#   scripts/table/members.sh list
#   scripts/table/members.sh add someone@gmail.com [player|director|admin]
#   scripts/table/members.sh remove someone@gmail.com
set -euo pipefail

cd "$(dirname "$0")/../.."
PROJECT=$(python3 -c "import json;print(json.load(open('.firebaserc'))['projects']['default'])")
BASE="https://firestore.googleapis.com/v1/projects/$PROJECT/databases/(default)/documents/members"

# Running any CLI command refreshes the saved access token
npx -y firebase-tools projects:list >/dev/null 2>&1
TOKEN=$(python3 -c "import json,os;print(json.load(open(os.path.expanduser('~/.config/configstore/firebase-tools.json')))['tokens']['access_token'])")
AUTH="Authorization: Bearer $TOKEN"

encode() { python3 -c "import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1].lower(), safe=''))" "$1"; }

case "${1:-}" in
	list)
		curl -sf -H "$AUTH" "$BASE?pageSize=300" | python3 -c "
import json, sys
for d in json.load(sys.stdin).get('documents', []):
    print(d['name'].rsplit('/', 1)[1], d.get('fields', {}).get('role', {}).get('stringValue', '?'))"
		;;
	add)
		EMAIL=${2:?email required}
		ROLE=${3:-player}
		case "$ROLE" in player|director|admin) ;; *) echo "role must be player, director or admin" >&2; exit 1 ;; esac
		curl -sf -X PATCH -H "$AUTH" -H 'Content-Type: application/json' \
			"$BASE/$(encode "$EMAIL")" -d "{\"fields\":{\"role\":{\"stringValue\":\"$ROLE\"}}}" >/dev/null
		echo "added $(echo "$EMAIL" | tr '[:upper:]' '[:lower:]') as $ROLE"
		;;
	remove)
		EMAIL=${2:?email required}
		curl -sf -X DELETE -H "$AUTH" "$BASE/$(encode "$EMAIL")" >/dev/null
		echo "removed $(echo "$EMAIL" | tr '[:upper:]' '[:lower:]')"
		;;
	*)
		sed -n '3,8p' "$0"
		exit 1
		;;
esac

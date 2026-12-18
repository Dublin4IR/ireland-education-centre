#!/usr/bin/env bash
# IEC's own monthly copy of the database (doc 06 11.6, doc 07 9.2). The Supabase Free plan has no daily backups, so this
# copy is the only backup. It makes the three files the Supabase CLI documents (roles, schema, data), encrypts each with
# gpg (AES-256, with an integrity check, on every normal Linux machine; openssl enc has none), proves each one decrypts,
# deletes the plain files, and prints a checklist. You upload the encrypted files by hand. See RUNBOOK.md.
#
#   scripts/monthly-copy.sh --db-url-file FILE | --db-url - | --db-url URL  [--out DIR] [--passphrase-file FILE]
#
# The database address (postgres://USER:PASSWORD@HOST:PORT/NAME, password percent-encoded) must be given in one of three
# ways, and no environment variable or .env file is ever read, so a copy is never made from a database you did not name:
#   --db-url-file FILE  the address is the first line of FILE, which only you may read (chmod 600);
#   --db-url -          the address is typed at a silent prompt;
#   --db-url URL        on the command line: it stays in your shell history and is visible in `ps`, so the script warns.
# The password is never printed: of the address only HOST:PORT/NAME is shown, and only after it passed a strict check;
# anything else wrong with it is refused without showing any of it. What the CLI says is cleaned of the address and the
# password. The key (passphrase) is asked for twice, or read from --passphrase-file, and goes to gpg through a pipe.
# The Supabase CLI itself gets the address on its own command line: that cannot be avoided, so run this on your own
# machine. The plain dumps are kept in memory-backed storage (XDG_RUNTIME_DIR or /dev/shm) when TMPDIR is not set, and
# removed after encryption. The copies go to ~/iec-copy-DATE by default. Needs the Supabase CLI (which needs Docker),
# gpg and sha256sum.
set +x -euo pipefail # +x: a `bash -x` trace must not show the address or the key
umask 077

die() { echo "monthly-copy: $*" >&2; exit "${CODE:-2}"; }
usage() { sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; }

url='' ufile='' out='' pfile=''
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --db-url|--db-url-file|--out|--passphrase-file)
      [ $# -ge 2 ] && [ -n "$2" ] || die "$1 needs a value"
      case "$1" in --db-url) url=$2 ;; --db-url-file) ufile=$2 ;; --out) out=$2 ;; *) pfile=$2 ;; esac
      shift 2 ;;
    # Never echo the value: it may be the address with its password (--db-url=... or a bare address).
    -*) die "unknown argument: ${1%%=*} (try --help; a value goes after a space, not after =)" ;;
    *) die "unexpected argument (the address goes after --db-url; try --help)" ;;
  esac
done

[ -z "$url" ] || [ -z "$ufile" ] || die "give the address once: --db-url or --db-url-file, not both"
[ -n "$url$ufile" ] || die "--db-url or --db-url-file is required: this script never guesses which database to copy"
if [ -n "$ufile" ]; then
  [ -f "$ufile" ] || die "--db-url-file: no such file"
  [ $(( 8#$(stat -c %a "$ufile") & 8#077 )) -eq 0 ] || die "--db-url-file: the file can be read by others: chmod 600 it"
  IFS= read -r url < "$ufile" || true
elif [ "$url" = - ]; then
  [ ! -t 0 ] || printf 'Database address (typing is hidden): ' >&2
  IFS= read -rs url || true
  [ ! -t 0 ] || echo >&2
else
  echo "monthly-copy: warning: --db-url URL keeps the password in your shell history and in the process list; prefer --db-url-file or --db-url -" >&2
fi

# The address is checked WITHOUT showing any of it. A raw @ in the password is understood (the host is what follows the
# LAST @); a raw / ? or # is refused, because the CLI's own parser would echo a piece of the password back.
bad() { die "the database address is not postgres://USER:PASSWORD@HOST:PORT/NAME with a valid host, port and name (none of it is shown)"; }
case "$url" in postgres://*|postgresql://*) ;; *) bad ;; esac
[[ ! "$url" =~ [[:space:][:cntrl:]] ]] || bad # a space or control character belongs in no address (a password has them percent-encoded)
rest=${url#*://}
case "$rest" in *@*) userinfo=${rest%@*}; after=${rest##*@} ;; *) userinfo=''; after=$rest ;; esac
[[ "$userinfo" != *[/?#]* ]] || bad # a raw / ? or # in the password: the CLI's own parser would complain with a piece of it, so it must be percent-encoded
case "$after" in */*) hostport=${after%%/*}; dbname=${after#*/}; dbname=${dbname%%\?*} ;; *) bad ;; esac
[[ "$hostport" =~ ^[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || bad
[[ "$dbname" =~ ^[A-Za-z0-9_-]+$ ]] || bad
shown="$hostport/$dbname" # all that is ever printed of the address
password=''
case "$userinfo" in *:*) password=${userinfo#*:} ;; esac
decoded=$(printf '%b' "${password//%/\\x}") # the password as the CLI may print it back
clean() { # stdin to stdout, with the address and the password in either form replaced
  local text; text=$(cat)
  text=${text//"$url"/<database address>}
  [ -z "$password" ] || text=${text//"$password"/<password>}
  [ -z "$decoded" ] || text=${text//"$decoded"/<password>}
  printf '%s\n' "$text"
}

for tool in supabase gpg sha256sum; do command -v "$tool" >/dev/null || CODE=1 die "$tool is not installed"; done

# The key. At least 16 characters; held by the Admin and the Builder, never kept next to the copies.
if [ -n "$pfile" ]; then
  [ -f "$pfile" ] || die "--passphrase-file: no such file"
  IFS= read -r key < "$pfile" || true
else
  [ -t 0 ] || die "no terminal to ask for the key: give --passphrase-file"
  read -rsp "Key for the copy (at least 16 characters): " key >&2; echo >&2
  read -rsp "Key again: " again >&2; echo >&2
  [ "$key" = "$again" ] || die "the two keys differ"
fi
[ "${#key}" -ge 16 ] || die "the key must be at least 16 characters"

date=$(date +%F)
out=${out:-"$HOME/iec-copy-$date"}
if [ -e "$out" ]; then [ -d "$out" ] && [ -z "$(ls -A "$out")" ] || die "$out exists and is not an empty folder"; made=0; else mkdir -p "$out"; made=1; fi
if [ -z "${TMPDIR:-}" ]; then # plain dumps only in memory-backed storage when we can
  for d in "${XDG_RUNTIME_DIR:-}" /dev/shm; do [ -n "$d" ] && [ -d "$d" ] && [ -w "$d" ] && { export TMPDIR=$d; break; }; done
fi
work=$(mktemp -d)
done_ok=0
cleanup() { rm -rf "$work"; if [ "$done_ok" != 1 ]; then rm -f "$out"/iec-*.gpg; [ "$made" = 1 ] && rmdir "$out" 2>/dev/null || true; fi; }
trap cleanup EXIT

echo "Copying $shown (password not shown) ..."
# ponytail: --db-url is the flag doc 07 9.2 names; newer CLI versions call it --remote. Change it here only.
DB_FLAG=--db-url
dump() { # name, then the extra flags
  local name=$1; shift
  if ! supabase db dump "$DB_FLAG" "$url" -f "$work/$name.sql" "$@" > "$work/log" 2>&1; then
    { echo "monthly-copy: the Supabase CLI failed on $name:"; clean < "$work/log"; } >&2
    CODE=1 die "no copy was made"
  fi
  [ -s "$work/$name.sql" ] || CODE=1 die "the $name file is empty: no copy was made"
}
dump roles --role-only
dump schema
dump data --data-only --use-copy

read -r rows tables < <(awk '/^COPY .* FROM stdin;$/ { inside = 1; t++; next } /^\\\.$/ { inside = 0; next } inside { r++ } END { print r + 0, t + 0 }' "$work/data.sql")
[ "$rows" -gt 0 ] || CODE=1 die "the data file has no rows: the default dump holds no data, so this is not a copy. No copy was made"

for name in roles schema data; do
  file="$out/iec-$date-$name.sql.gpg"
  gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3 --symmetric --cipher-algo AES256 --output "$file" "$work/$name.sql" 3< <(printf '%s\n' "$key")
  [ "$(gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$file" 3< <(printf '%s\n' "$key") | sha256sum)" = "$(sha256sum < "$work/$name.sql")" ] || CODE=1 die "$file does not decrypt to the dump"
done
done_ok=1

echo
echo "Done. Copy of $shown made on $date, in $out:"
for name in roles schema data; do printf '  %-34s %9s bytes\n' "iec-$date-$name.sql.gpg" "$(stat -c %s "$out/iec-$date-$name.sql.gpg")"; done
echo "  The data file holds $rows rows in $tables tables. Each file was decrypted again and matches the dump."
echo
echo "Still to do, by hand:"
echo "  [ ] Upload the three .gpg files to the team's backup folder in Google Drive (the folder is still to be confirmed)."
echo "  [ ] Keep the last 3 copies there and delete the older ones. Deleted data can live on in them for about 3 months."
echo "  [ ] The key is held by the Admin and the Builder. It is not in Drive, in the repository or in this folder."
echo "  [ ] Delete this folder from this computer: $out"
echo "  [ ] Each quarter, do the restore test in RUNBOOK.md with the newest copy."

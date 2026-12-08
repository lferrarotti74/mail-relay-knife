#!/bin/bash

# ==============================================================================
# Mail Relay Testing Script
# ==============================================================================
# This script sends a test email through an SMTP server (e.g., mail-relay-knife).
# It uses 'curl' to handle the SMTP protocol, supporting both anonymous and
# authenticated relaying.
#
# Prerequisites:
#   - curl must be installed.
#
# Usage:
#   ./test_relay.sh [options]
#
# ==============================================================================

# Default Configuration
HOST="localhost"
PORT="587"
FROM="test@example.com"
TO="recipient@example.com"
SUBJECT="Test Email from Script"
BODY="This is a test email sent via the test_relay.sh script."
USER=""
PASSWORD="${TEST_RELAY_PASSWORD:-}"   # prefer the env var: -w is visible in `ps`
VERBOSE=false
USE_TLS=false
INSECURE_SSL=false

# Colors for output
GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Function to display help message
show_help() {
    echo "Usage: $0 [options]"
    echo ""
    echo "Options:"
    echo "  -h <host>      SMTP Server Host (default: localhost)"
    echo "  -p <port>      SMTP Server Port (default: 587)"
    echo "  -f <from>      Sender Email Address (default: test@example.com)"
    echo "  -t <to>        Recipient Email Address (default: recipient@example.com)"
    echo "  -s <subject>   Email Subject"
    echo "  -b <body>      Email Body"
    echo "  -u <user>      SMTP Username (for authentication)"
    echo "  -w <password>  SMTP Password (or set TEST_RELAY_PASSWORD; avoids exposing it in ps)"
    echo "  -S             Force STARTTLS (upgrade connection to TLS)"
    echo "  -k             Allow insecure SSL connections (skip certificate check)"
    echo "  -v             Enable Verbose output (curl details)"
    echo "  --help         Show this help message"
    echo ""
    echo "Examples:"
    echo "  1. Simple test (Anonymous/Internal IP):"
    echo "     $0 -t myemail@example.com"
    echo ""
    echo "  2. Authenticated test:"
    echo "     $0 -u myuser -w mypass -t myemail@example.com"
    echo ""
    echo "  3. Test on specific port (e.g., Submission port 587) with TLS:"
    echo "     $0 -p 587 -S -u myuser -w mypass -t myemail@example.com"
    echo ""
}

# Check for curl
if ! command -v curl &> /dev/null; then
    echo -e "${RED}Error: 'curl' is not installed. Please install it to use this script.${NC}" >&2
    exit 1
fi

# Parse command line arguments
while getopts "h:p:f:t:s:b:u:w:Svk-:" opt; do
    case ${opt} in
        h) HOST=$OPTARG ;;
        p) PORT=$OPTARG ;;
        f) FROM=$OPTARG ;;
        t) TO=$OPTARG ;;
        s) SUBJECT=$OPTARG ;;
        b) BODY=$OPTARG ;;
        u) USER=$OPTARG ;;
        w) PASSWORD=$OPTARG ;;
        S) USE_TLS=true ;;
        v) VERBOSE=true ;;
        k) INSECURE_SSL=true ;;
        -)
            case "${OPTARG}" in
                help) show_help; exit 0 ;;
                *) echo "Invalid option: --${OPTARG}"; show_help; exit 1 ;;
            esac
            ;;
        \?) echo "Invalid option: -$OPTARG" >&2; show_help; exit 1 ;;
        *) show_help; exit 1 ;;
    esac
done

# Prepare Email Content
DATE=$(date -R)
EMAIL_FILE=$(mktemp)
trap 'rm -f "$EMAIL_FILE"' EXIT

cat <<EOF > "$EMAIL_FILE"
From: $FROM
To: $TO
Subject: $SUBJECT
Date: $DATE

$BODY
EOF

# Build curl command (as an array: no eval, safe with spaces/quotes in any value)
URL="smtp://$HOST:$PORT"
CMD=(curl --url "$URL" --mail-from "$FROM" --mail-rcpt "$TO" --upload-file "$EMAIL_FILE")

# Add Auth if provided
if [[ -n "$USER" ]]; then
    CMD+=(--user "$USER:$PASSWORD")
fi

# Add TLS flag if requested
if [[ "$USE_TLS" = true ]]; then
    CMD+=(--ssl-reqd)
fi

# Add Insecure flag if requested
if [[ "$INSECURE_SSL" = true ]]; then
    CMD+=(-k)
fi

# Add Verbose flag
if [[ "$VERBOSE" = true ]]; then
    CMD+=(-v)
else
    CMD+=(-s)
fi

echo -e "${YELLOW}Sending email to $TO from $FROM via $HOST:$PORT...${NC}"

# Execute
"${CMD[@]}"
EXIT_CODE=$?

# Cleanup
rm -f "$EMAIL_FILE"

# Check Result
if [[ $EXIT_CODE -eq 0 ]]; then
    echo -e "${GREEN}Success! Email sent to $TO from $FROM${NC}"
else
    echo -e "${RED}Failed to send email. (Exit Code: $EXIT_CODE)${NC}" >&2
    echo "Tip: Use -v to see detailed error logs." >&2
fi

exit $EXIT_CODE

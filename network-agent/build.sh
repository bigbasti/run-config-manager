#!/bin/sh
set -eu
cd "$(dirname "$0")"
"${MVN:-mvn}" -q package
cp target/rcm-network-agent.jar ../media/agent/rcm-network-agent.jar

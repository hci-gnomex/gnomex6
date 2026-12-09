#!/bin/bash
set -e

PROPS="${CATALINA_HOME}/conf/catalina.properties"

# Append GNomEx database properties so context.xml variable substitution works.
# The EncryptedDataSourceFactory reads these at Tomcat startup.
if ! grep -q 'hci.gnomex.driverClassName' "$PROPS" 2>/dev/null; then
  cat >> "$PROPS" <<EOF

# ----- GNomEx database (injected by docker-entrypoint.sh) -----
hci.gnomex.driverClassName=${GNOMEX_DB_DRIVER}
hci.gnomex.url=${GNOMEX_DB_URL}
hci.gnomex.username=${GNOMEX_DB_USER}
hci.gnomex.password=${GNOMEX_DB_PASSWORD}

hci.gnomexguest.driverClassName=${GNOMEX_DB_DRIVER}
hci.gnomexguest.url=${GNOMEX_DB_URL}
hci.gnomexguest.username=${GNOMEX_DB_USER}
hci.gnomexguest.password=${GNOMEX_DB_PASSWORD}

hci.mailserver=${GNOMEX_MAIL_SERVER:-localhost}
EOF
  echo "docker-entrypoint: wrote GNomEx properties to catalina.properties"
fi

exec "$@"

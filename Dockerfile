# ============================================================
# GNomEx 6 — multi-stage Docker build
# Produces a Tomcat 9 image with the compiled WAR deployed.
# ============================================================

# ── Stage 1: build ───────────────────────────────────────────
FROM eclipse-temurin:17-jdk AS builder

# Install Node 12 for the Angular 9 frontend build (EOL — use binary archive)
ARG NODE_VERSION=12.22.12
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates xz-utils && \
    curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
      | tar -xJf - -C /usr/local --strip-components=1 && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /build

# Copy Gradle wrapper and config first (layer caching)
COPY gradlew settings.gradle build.gradle common.gradle build.properties ./
COPY gradle/ gradle/
RUN sed -i 's/\r$//' gradlew build.properties && chmod +x gradlew

# Copy dependency JARs and subprojects (layer caching)
COPY lib/ lib/
COPY libEnv/ libEnv/
COPY gnomex_crypt/ gnomex_crypt/
COPY gnomex_tomcat_support/ gnomex_tomcat_support/

# Pre-download Gradle distribution and backend dependencies
RUN ./gradlew --no-daemon dependencies :gnomex_crypt:dependencies :gnomex_tomcat_support:dependencies || true

# Copy Angular project and install npm deps (layer caching)
COPY gnomex_ng/package.json gnomex_ng/package-lock.json gnomex_ng/
RUN cd gnomex_ng && npm ci

# Copy the rest of the source
COPY src/ src/
COPY META-INF/ META-INF/
COPY scripts/ scripts/
COPY UCSCExecutables/ UCSCExecutables/
COPY gnomex_ng/ gnomex_ng/

# Build subproject JARs
RUN ./gradlew --no-daemon :gnomex_crypt:jar :gnomex_tomcat_support:jar

# Adjust Shiro for Linux paths, switch to MySQL, build the opensource WAR
# opensourceWar bundles context_opensource.xml (MySQL, no LDAP dependency)
RUN ./gradlew --no-daemon adjustShiroForLinux makeMySQL jar clientJar copyScripts opensourceWar

# Build Angular frontend — point to tarball-installed node so Gradle finds npm-cli.js
ENV NG_NODE=/usr/local/bin/node
RUN ./gradlew --no-daemon :gnomex_ng:ngBuildDevTomcat

# Package WAR with Angular
RUN ./gradlew --no-daemon copyAngular

# ── Stage 2: runtime ────────────────────────────────────────
FROM tomcat:9-jdk17-temurin

LABEL maintainer="GNomEx <https://github.com/hci-gnomex/gnomex6>"
LABEL description="GNomEx Genomic LIMS and Data Repository"

# Remove default webapps
RUN rm -rf ${CATALINA_HOME}/webapps/*

# Copy the built WAR
COPY --from=builder /build/build/libs/gnomex6.war ${CATALINA_HOME}/webapps/gnomex.war

# Copy Tomcat support JARs (realm, encryption) into Tomcat lib
COPY --from=builder /build/gnomex_tomcat_support/build/libs/*.jar ${CATALINA_HOME}/lib/
COPY --from=builder /build/gnomex_crypt/build/libs/*.jar ${CATALINA_HOME}/lib/

# Copy JDBC drivers into Tomcat lib
COPY config/tomcat_config/sqljdbc4.jar ${CATALINA_HOME}/lib/
COPY config/tomcat_config/mysql-connector-java-5.0.8-bin.jar ${CATALINA_HOME}/lib/

# Create the properties directory Shiro expects
RUN mkdir -p /properties/auth

# Java 17 module access flags required by GNomEx
ENV JAVA_OPTS="\
  --add-opens=java.base/java.lang=ALL-UNNAMED \
  --add-opens=java.base/java.lang.invoke=ALL-UNNAMED \
  --add-opens=java.base/java.io=ALL-UNNAMED \
  --add-opens=java.base/java.util=ALL-UNNAMED \
  --add-opens=java.base/java.util.concurrent=ALL-UNNAMED \
  --add-opens=java.rmi/sun.rmi.transport=ALL-UNNAMED \
  -Djava.awt.headless=true"

# Default database config (override at runtime with environment variables).
# Passwords are NOT baked in — set GNOMEX_DB_PASSWORD at run time.
ENV GNOMEX_DB_DRIVER="com.mysql.jdbc.Driver" \
    GNOMEX_DB_URL="jdbc:mysql://db:3306/gnomex?useSSL=false&allowPublicKeyRetrieval=true" \
    GNOMEX_DB_USER="gnomex" \
    GNOMEX_DB_PASSWORD="" \
    GNOMEX_MAIL_SERVER="localhost"

# Entrypoint script writes catalina.properties from env vars, then starts Tomcat
COPY docker-entrypoint.sh /docker-entrypoint.sh
RUN chmod +x /docker-entrypoint.sh

EXPOSE 8080

ENTRYPOINT ["/docker-entrypoint.sh"]
CMD ["catalina.sh", "run"]

{{/*
Common helpers.
*/}}

{{- define "agent-platform.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "agent-platform.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{- define "agent-platform.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "agent-platform.labels" -}}
helm.sh/chart: {{ include "agent-platform.chart" . }}
app.kubernetes.io/name: {{ include "agent-platform.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{- define "agent-platform.selectorLabels" -}}
app.kubernetes.io/name: {{ include "agent-platform.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "agent-platform.componentLabels" -}}
{{ include "agent-platform.selectorLabels" .root }}
app.kubernetes.io/component: {{ .component }}
{{- end }}

{{- define "agent-platform.image" -}}
{{- $image := .image -}}
{{- printf "%s:%s" $image.repository ($image.tag | default .root.Chart.AppVersion) }}
{{- end }}

{{- define "agent-platform.secretName" -}}
{{- if .Values.existingSecret }}
{{- .Values.existingSecret }}
{{- else }}
{{- include "agent-platform.fullname" . }}
{{- end }}
{{- end }}

{{- define "agent-platform.postgresName" -}}
{{- printf "%s-postgres" (include "agent-platform.fullname" .) }}
{{- end }}

{{- define "agent-platform.webUrl" -}}
{{- if .Values.api.webUrl }}
{{- .Values.api.webUrl }}
{{- else if .Values.ingress.enabled }}
{{- printf "%s://%s" (ternary "https" "http" (not (empty .Values.ingress.tls))) .Values.ingress.web.host }}
{{- end }}
{{- end }}

{{- define "agent-platform.apiUrl" -}}
{{- $host := "" }}
{{- if .Values.ingress.enabled }}{{ $host = .Values.ingress.api.host }}{{ end }}
{{- if .Values.api.authBaseUrl }}
{{- .Values.api.authBaseUrl }}
{{- else if $host }}
{{- printf "%s://%s" (ternary "https" "http" (not (empty .Values.ingress.tls))) $host }}
{{- end }}
{{- end }}

{{/* Effective Pod securityContext: global defaults, component overrides win. */}}
{{- define "agent-platform.podSecurityContext" -}}
{{- toYaml (mergeOverwrite (dict) .root.Values.podSecurityContext (default (dict) .overrides)) }}
{{- end }}

{{- define "agent-platform.containerSecurityContext" -}}
{{- toYaml (mergeOverwrite (dict) .root.Values.containerSecurityContext (default (dict) .overrides)) }}
{{- end }}

{{/* PVC name for the controller workspace volume. */}}
{{- define "agent-platform.workspaceClaim" -}}
{{- if .Values.persistence.existingClaim }}
{{- .Values.persistence.existingClaim }}
{{- else }}
{{- printf "%s-workspaces" (include "agent-platform.fullname" .) }}
{{- end }}
{{- end }}

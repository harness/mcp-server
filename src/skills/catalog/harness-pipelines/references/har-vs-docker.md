# Container Registry Steps: HAR vs External Docker Registries

In v0 `BuildAndPushDockerRegistry`, `registryRef` (HAR) and `connectorRef` (external registries) are **mutually exclusive**.

- **Harness Artifact Registry (`harness_list(resource_type="registry")`, omit `connectorRef`):**
  ```yaml
  - step:
      type: BuildAndPushDockerRegistry
      name: Push HAR
      identifier: push_har
      spec:
        registryRef: my_har_registry
        repo: backend-service
        tags: [<+pipeline.sequenceId>]
  ```
- **External Docker Registry (`harness_list(resource_type="connector")`, omit `registryRef`; or `BuildAndPushECR`/`BuildAndPushGAR`/`BuildAndPushACR` for cloud auth):**
  ```yaml
  - step:
      type: BuildAndPushDockerRegistry
      name: Push Docker
      identifier: push_docker
      spec:
        connectorRef: dockerhub_connector
        repo: myorg/backend-service
        tags: [<+pipeline.sequenceId>]
  ```

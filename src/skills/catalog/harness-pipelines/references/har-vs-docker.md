# v0 registry choice

For `BuildAndPushDockerRegistry`, resolve exactly one reference:

- Harness Artifact Registry: list `registry` and use `registryRef`.
- External Docker: list `connector` and use `connectorRef`. For cloud authentication check the provider-specific ECR, GAR or ACR step.

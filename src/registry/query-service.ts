/** query-service paths shared by every resource that runs HQL. */
export const QUERY_SVC =
  "/query-service/grpc/io.harness.platform.query.service.api.v1.QueryServiceGrpc";

export const HQL_EXECUTE_PATH = `${QUERY_SVC}/executeQuery`;

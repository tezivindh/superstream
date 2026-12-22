package app.superstream.update;

final class ReleaseVersion {
    static int code(String version) {
        if (!version.matches("v?(0|[1-9][0-9]{0,4})[.](0|[1-9][0-9]?)[.](0|[1-9][0-9]?)"))
            throw new IllegalArgumentException("Expected a stable x.y.z version");
        String[] p = version.replace("v","").split("[.]");
        return Integer.parseInt(p[0])*10000 + Integer.parseInt(p[1])*100 + Integer.parseInt(p[2]);
    }
}

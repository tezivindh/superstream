package app.superstream.update;

import static org.junit.Assert.*;
import org.junit.Test;

public class ReleaseVersionTest {
    @Test public void ordersTagsLikeGradle() {
        assertEquals(11009,ReleaseVersion.code("v1.10.9"));
        assertTrue(ReleaseVersion.code("2.0.0") > ReleaseVersion.code("1.99.99"));
    }

    @Test public void rejectsInvalidTags() {
        for (String tag : new String[]{"1.2.100","v1.2.3-beta","1.100.0","01.0.0"})
            assertThrows(IllegalArgumentException.class, () -> ReleaseVersion.code(tag));
    }
}

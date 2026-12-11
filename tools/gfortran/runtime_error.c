/* Minimal replacement for runtime/error.c's runtime_error(), which is
   the only external libgfortran entry point reachable from
   intrinsics/etime.c.  The real implementation drags in the I/O and
   backtrace machinery; ETIME only needs it for the "TARRAY too small"
   error path, so a self-contained abort-with-message is sufficient.

   Including libgfortran.h gives this definition the same
   _gfortrani_* symbol renaming the real library uses.  */

#include "libgfortran.h"

#include <stdio.h>
#include <stdlib.h>
#include <stdarg.h>

void
runtime_error (const char *message, ...)
{
  va_list ap;

  va_start (ap, message);
  fputs ("Fortran runtime error: ", stderr);
  vfprintf (stderr, message, ap);
  fputc ('\n', stderr);
  va_end (ap);

  abort ();
}

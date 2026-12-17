import Link from 'next/link'

export default function NotFound() {
  return (
    <>
      <h1>Page not found</h1>
      <p className="lead">That order or page does not exist.</p>
      <p>
        <Link className="button" href="/">
          Go to checkout
        </Link>
      </p>
    </>
  )
}
